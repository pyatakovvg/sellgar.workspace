// Isolated manager HTTP contour. Identity/profile are fixtures; Order commands use real RMQ.
// The caller owns random schemas, queues and cleanup of every app in context.apps.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { randomUUID, randomBytes } = require('node:crypto');
const { resolve } = require('node:path');

module.exports = async function createOrderAdminHttpFixture(context, options = {}) {
  const gatewayRoot = resolve(context.workspace, 'backend/gateway/sellgar.admin.gateway/code');
  const local = createRequire(resolve(gatewayRoot, 'package.json'));
  local('reflect-metadata');
  const load = path => local(resolve(gatewayRoot, 'dist', path));
  const { Test } = local('@nestjs/testing');
  const { ConfigModule, ConfigService } = local('@nestjs/config');
  const { Reflector } = local('@nestjs/core');
  const { Controller, Post, Get, Req, Res, UnauthorizedException, ValidationPipe } = local('@nestjs/common');
  const cookieParser = local('cookie-parser');
  const { SessionAuthGuard } = load('api/identity_srv/helpers/session-auth/guards/session-auth.guard');
  const { AuthCookieService } = load('api/identity_srv/helpers/session-auth/cookie/auth-cookie.service');
  const { AuthSessionContextService } = load('api/identity_srv/helpers/session-auth/context/auth-session-context.service');
  const { Public } = load('api/identity_srv/helpers/session-auth/decorators/public.decorator');
  const actorUuid = randomUUID();
  const sessionUuid = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const cookieName = 'admin.order-management.smoke.sid';
  const now = new Date().toISOString();
  let cookies;
  const profile = {
    user: { uuid: actorUuid, login: 'manager@example.org', isBlocked: false, createdAt: now, updatedAt: now },
    person: { uuid: randomUUID(), name: 'Тестовый', surname: 'Менеджер', patronymic: '', birthday: '1990-01-01T00:00:00.000Z', sex: 'MALE', createdAt: now, updatedAt: now },
  };
  class FixtureAuthController {
    signIn(req, res) {
      // Explicitly fixture-only credentials, independent of the real Identity service.
      if (req.body?.login !== 'manager@example.org' || req.body?.password !== 'test') throw new UnauthorizedException();
      cookies.set(res, secret);
      res.status(200).json({ data: null, meta: {} });
    }
    profile() { return profile; }
    signOut(_req, res) { cookies.clear(res); res.status(200).json({ data: null, meta: {} }); }
  }
  Controller('v1/auth')(FixtureAuthController);
  for (const [method, path] of [['signIn', 'sign-in'], ['signOut', 'sign-out']]) {
    const descriptor = Object.getOwnPropertyDescriptor(FixtureAuthController.prototype, method);
    Post(path)(FixtureAuthController.prototype, method, descriptor);
    Public()(FixtureAuthController.prototype, method, descriptor);
    Req()(FixtureAuthController.prototype, method, 0);
    Res()(FixtureAuthController.prototype, method, 1);
  }
  Get('profile')(FixtureAuthController.prototype, 'profile', Object.getOwnPropertyDescriptor(FixtureAuthController.prototype, 'profile'));
  const config = {
    ...context.cartEnv,
    AMQP_ORDER_SRV_COMMAND_QUEUE: context.queues.order,
    AUTH_COOKIE: cookieName, AUTH_COOKIE_SECURE: 'false', AUTH_COOKIE_SAME_SITE: 'lax', AUTH_COOKIE_PATH: '/',
  };
  const module = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true, skipProcessEnv: true, load: [() => config] }), load('api/order_srv/v1/api.module').ApiOrderV1Module],
    controllers: [FixtureAuthController],
  }).compile();
  const app = module.createNestApplication();
  context.apps.push(app);
  cookies = new AuthCookieService(app.get(ConfigService));
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new (load('common/exceptions/all-exception.filter').AllExceptionsFilter)());
  app.useGlobalGuards(new SessionAuthGuard(new Reflector(), {
    verify: async input => ({ data: input.sessionSecret === secret && input.gateway === 'admin_gw' ? { status: 'active', userId: actorUuid, sessionId: sessionUuid } : { status: 'revoked' }, meta: {} }),
  }, cookies, new AuthSessionContextService()));
  app.enableCors({ origin: 'http://localhost:3002', credentials: true });
  app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  await app.listen(options.port || 0, '127.0.0.1');
  const base = await app.getUrl();
  async function http(path, body, session = true) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Isolated order manager smoke', 'x-device-id': 'order-management-smoke', ...(session ? { cookie: `${cookieName}=${secret}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await http('/v1/orders', undefined, false)).status, 401, 'Manager list must reject a missing Admin session');
  return { base, http, actorUuid };
};
