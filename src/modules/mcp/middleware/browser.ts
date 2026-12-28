import { RequestHandler } from 'express';
import { McpRateLimitHandler } from '../handlers/McpRateLimit.handler';
import { audit } from '../handlers/McpAudit.handler';
import { digest } from '../util/mcpCredentials';
import jwt from 'jsonwebtoken';

const limits = new McpRateLimitHandler();
const automation =
  /\b(ChatGPT-User|Claude-User|Perplexity-User|GPTBot|ClaudeBot|OAI-SearchBot|GrokBot|Bytespider|Amazonbot)\b/i;
const uncertain = /HeadlessChrome|PhantomJS|Selenium|Playwright/i;

export const browserGuard: RequestHandler = async (req, res, next) => {
  if (process.env.FAP_BROWSER_GUARD !== 'true' || req.method === 'OPTIONS') return next();
  const ua = req.get('user-agent') || '';
  const known = automation.test(ua);
  const header = req.get('authorization');
  if (!known && !header?.startsWith('Bearer ')) return next();
  try {
    if (known) {
      await audit(undefined, 'browser_automation_blocked', { target: req.method });
      res.status(403).json({ message: 'Use an approved FreeAgentPortal MCP connection.' });
      return;
    }
    if (['GET', 'HEAD'].includes(req.method) && !uncertain.test(ua)) return next();
    let claims: jwt.JwtPayload;
    try {
      claims = jwt.verify(header!.slice(7), process.env.JWT_SECRET!, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      return next();
    }
    if (!claims.userId) return next();
    let challenge = uncertain.test(ua);
    try {
      await limits.consume('web', String(claims.userId), 40);
    } catch (error) {
      if ((error as any).status !== 429) throw error;
      challenge = true;
    }
    const age = Date.now() - Number(claims.iat) * 1000;
    if (challenge && !(claims.personalLogin === true && age >= 0 && age < 120000)) {
      await audit(undefined, 'browser_verification_requested', {
        actorKey: 'browser:' + digest(String(claims.userId)),
        target: req.method,
      });
      res
        .status(401)
        .json({ code: 'verification_required', message: 'Please sign in again with your own password to continue.' });
      return;
    }
    if (challenge)
      await audit(undefined, 'browser_verification_passed', {
        actorKey: 'browser:' + digest(String(claims.userId)),
        target: req.method,
      });
    next();
  } catch {
    res.status(503).json({ message: 'Verification unavailable. Try again shortly.' });
  }
};
