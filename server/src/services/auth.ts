import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppContext, Variables } from "../core/hono-types";
import { profileAsync } from "../core/server-timing";
import { setJWTCookie } from "../core/hono-middleware";
import { users } from "../db/schema";
import {
    BadRequestError,
    ForbiddenError,
    InternalServerError,
} from "../errors";


// Aggregate failed password attempts by site and IP. Passwords and usernames are never stored.
async function recordLoginFailure(c: AppContext): Promise<void> {
    try {
        const securityDb = c.env.SECURITY_DB;
        if (!securityDb) return;
        const ip = c.req.header("CF-Connecting-IP") || "0.0.0.0";
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
        const ipHash = Array.from(new Uint8Array(bytes)).map(v => v.toString(16).padStart(2, "0")).join("");
        const siteId = new URL(c.req.url).hostname.toLowerCase() === "icp.otaoi.top" ? "icp" : "blog";
        await securityDb.prepare(
            "INSERT INTO site_login_failures(site_id,ip,ip_hash,failed_count,last_attempt,last_path) VALUES(?,?,?,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?) ON CONFLICT(site_id,ip_hash) DO UPDATE SET ip=excluded.ip,failed_count=site_login_failures.failed_count+1,last_attempt=excluded.last_attempt,last_path=excluded.last_path"
        ).bind(siteId, ip, ipHash, c.req.path).run();
    } catch (error) {
        console.error("Failed to record shared login failure", error);
    }
}

// Hash password using SHA-256
async function hashPassword(password: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
}

// Verify Cloudflare Turnstile token
async function verifyTurnstile(
    secret: string,
    token: string,
    remoteIp?: string
): Promise<boolean> {
    try {
        const body = new URLSearchParams({
            secret,
            response: token,
        });

        if (remoteIp) {
            body.append("remoteip", remoteIp);
        }

        const response = await fetch(
            "https://challenges.cloudflare.com/turnstile/v0/siteverify",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                body,
            }
        );

        if (!response.ok) {
            return false;
        }

        const result = await response.json() as {
            success?: boolean;
            action?: string;
        };

        return result.success === true && result.action === "login";
    } catch {
        return false;
    }
}

export function PasswordAuthService(): Hono<{
    Bindings: Env;
    Variables: Variables;
}> {
    const app = new Hono<{
        Bindings: Env;
        Variables: Variables;
    }>();

    // Login with username and password
    app.post("/login", async (c: AppContext) => {
        const jwt = c.get('jwt');
        const db = c.get('db');
        const env = c.env;

        // Parse login request
        const {
            username,
            password,
            turnstileToken
        } = await profileAsync(
            c,
            'auth_login_parse',
            () => c.req.json()
        ) as {
            username: string;
            password: string;
            turnstileToken: string;
        };

        if (!username || !password) {
            await recordLoginFailure(c);
            throw new BadRequestError('Username and password are required');
        }

        // Require Turnstile secret
        const turnstileSecret = env.BLOG_ICP_VISIBLE_TURNSTILE_SECRET_KEY;

        if (!turnstileSecret) {
            throw new InternalServerError('Turnstile secret is not configured');
        }

        // Require Turnstile token
        if (!turnstileToken || typeof turnstileToken !== 'string') {
            await recordLoginFailure(c);
            throw new ForbiddenError('Human verification required');
        }

        // Verify Turnstile with Cloudflare
        const verified = await profileAsync(
            c,
            'auth_turnstile_verify',
            () => verifyTurnstile(
                turnstileSecret,
                turnstileToken,
                c.req.header('CF-Connecting-IP')
            )
        );

        if (!verified) {
            await recordLoginFailure(c);
            throw new ForbiddenError('Human verification failed');
        }

        // Check if admin credentials are configured
        const adminUsername = env.ADMIN_USERNAME;
        const adminPassword = env.ADMIN_PASSWORD;

        if (!adminUsername || !adminPassword) {
            throw new BadRequestError('Admin credentials not configured');
        }

        // Hash the provided password
        const hashedPassword = await profileAsync(
            c,
            'auth_login_hash',
            () => hashPassword(password)
        );

        // Check if this is the admin login
        if (username === adminUsername) {
            const expectedHash = await profileAsync(
                c,
                'auth_admin_hash',
                () => hashPassword(adminPassword)
            );

            if (hashedPassword !== expectedHash) {
                await recordLoginFailure(c);
                throw new ForbiddenError('Invalid credentials');
            }

            // Find or create admin user
            let user = await profileAsync(
                c,
                'auth_admin_lookup',
                () => db.query.users.findFirst({
                    where: eq(users.openid, "admin")
                })
            );

            if (!user) {
                // Create admin user if not exists
                const result = await profileAsync(
                    c,
                    'auth_admin_insert',
                    () => db.insert(users).values({
                        username: adminUsername,
                        openid: "admin",
                        avatar: "",
                        permission: 1,
                        password: expectedHash,
                    }).returning({ insertedId: users.id })
                );

                if (!result || result.length === 0) {
                    throw new InternalServerError('Failed to create admin user');
                }

                user = await profileAsync(
                    c,
                    'auth_admin_reload',
                    () => db.query.users.findFirst({
                        where: eq(users.id, result[0].insertedId)
                    })
                );
            }

            if (!user) {
                throw new InternalServerError('Failed to get admin user');
            }

            if (user.password !== expectedHash) {
                // Update admin password if changed
                await profileAsync(
                    c,
                    'auth_admin_sync',
                    () => db.update(users)
                        .set({
                            password: expectedHash,
                            username: adminUsername
                        })
                        .where(eq(users.id, user.id))
                );
            }

            // Generate JWT token
            const token = await profileAsync(
                c,
                'auth_admin_token',
                () => jwt.sign({ id: user.id })
            );

            // Set JWT cookie
            setJWTCookie(c, token);

            return c.json({
                success: true,
                token: token,
                user: {
                    id: user.id,
                    username: user.username,
                    avatar: user.avatar,
                    permission: user.permission === 1,
                }
            });
        }

        // Regular user login
        const user = await profileAsync(
            c,
            'auth_user_lookup',
            () => db.query.users.findFirst({
                where: eq(users.username, username)
            })
        );

        if (!user || !user.password) {
            await recordLoginFailure(c);
            throw new ForbiddenError('Invalid credentials');
        }

        if (user.password !== hashedPassword) {
            await recordLoginFailure(c);
            throw new ForbiddenError('Invalid credentials');
        }

        // Generate JWT token
        const token = await profileAsync(
            c,
            'auth_user_token',
            () => jwt.sign({ id: user.id })
        );

        // Set JWT cookie
        setJWTCookie(c, token);

        return c.json({
            success: true,
            token: token,
            user: {
                id: user.id,
                username: user.username,
                avatar: user.avatar,
                permission: user.permission === 1,
            }
        });
    });

    // Check if password login is available
    app.get("/status", async (c: AppContext) => {
        const env = c.env;

        return c.json({
            github: !!(env.RIN_GITHUB_CLIENT_ID && env.RIN_GITHUB_CLIENT_SECRET),
            password: !!(env.ADMIN_USERNAME && env.ADMIN_PASSWORD),
        });
    });

    return app;
}
