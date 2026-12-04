import { Hono } from "hono";
import { FRIEND_CODE } from "../src/friends-data";
import { deleteAccount, logout, readMe, updateNames } from "./account";
import { handleAuth, type Provider } from "./auth";
import { isLanguage, issueTicket, readBoard, submitRun } from "./daily";
import {
  answerRequest,
  joinByCode,
  readCode,
  readFriends,
  requestFriend,
  resetCode,
  unfriend,
  withdrawRequest,
} from "./friends";
import { type Env, fail } from "./http";
import { issueRankedTicket, parseSetup, readLeaderboard, readPercentile, submitRankedRun } from "./leaderboard";
import { connectLive, inviteFriend, setPresence } from "./live";
import {
  type AppContext,
  type AppEnv,
  adminApiGate,
  adminPageGate,
  methodNotAllowed,
  originGuard,
  rateLimit,
  rawPath,
  signedIn,
  signedInRead,
  signInEnabled,
  under,
} from "./middleware";
import { friendsPage, publicProfilePage, racePage } from "./pages";
import { handleProfile } from "./profile";
import { readPublicProfile, setPublicProfile } from "./public";
import { createRace, joinRace } from "./race";
import { readBadgeRarity, readStats } from "./stats";

export { UserHub } from "./live";
export { RaceRoom } from "./race";

const url = (c: AppContext): URL => new URL(c.req.url);

// Hono throws when there is no context, which is how the tests call the worker
function executionContext(c: AppContext): AppContext["executionCtx"] | undefined {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

// Routes match the raw path, never a decoded one, so /api/%6De is not /api/me.
const api = new Hono<AppEnv>({ getPath: rawPath }).basePath("/api");

api.onError(serverError);
api.notFound(() => fail("not_found", 404));
api.use(originGuard, rateLimit, adminApiGate);

api.get("/auth/:provider{github|google}", (c) => auth(c, false));
api.get("/auth/:provider{github|google}/callback", (c) => auth(c, true));

api.get("/me", (c) => readMe(c.req.raw, c.env));
api.post("/me", signedIn, (c) => updateNames(c.req.raw, c.env, c.var.user));
api.delete("/me", signedIn, (c) => deleteAccount(c.req.raw, c.env, c.var.user));
api.all("/me", methodNotAllowed);

api.post("/me/public", signedIn, (c) => setPublicProfile(c.req.raw, c.env, c.var.user));
api.all("/me/public", methodNotAllowed);
api.post("/me/presence", signedIn, (c) => setPresence(c.req.raw, c.env, c.var.user));
api.all("/me/presence", methodNotAllowed);

api.post("/logout", signInEnabled, (c) => logout(c.req.raw, c.env));
api.all("/logout", methodNotAllowed);

api.post("/daily/ticket", signedIn, (c) => issueTicket(c.req.raw, c.env, c.var.user));
api.all("/daily/ticket", methodNotAllowed);
api.post("/daily/runs", signedIn, (c) => submitRun(c.req.raw, c.env, c.var.user));
api.all("/daily/runs", methodNotAllowed);
api.get("/daily/:daily{[0-9]+}/:language{[a-z]+}", (c) => {
  const { daily, language } = c.req.param();
  if (daily.length > 6 || !isLanguage(language)) return fail("not_found", 404);
  return readBoard(c.req.raw, c.env, Number(daily), language);
});

api.post("/runs/ticket", signedIn, (c) => issueRankedTicket(c.req.raw, c.env, c.var.user));
api.all("/runs/ticket", methodNotAllowed);
api.post("/runs", signedIn, (c) => submitRankedRun(c.req.raw, c.env, c.var.user));
api.all("/runs", methodNotAllowed);
api.get("/leaderboard/:mode{[a-z]+}/:length{[0-9]+}/:language{[a-z]+}", (c) => {
  const { mode, length, language } = c.req.param();
  const setup = length.length > 3 ? null : parseSetup(mode, length, language);
  return setup ? readLeaderboard(c.req.raw, c.env, setup) : fail("not_found", 404);
});
api.get("/percentile/:mode{[a-z]+}/:length{[0-9]+}/:language{[a-z]+}", (c) => {
  const { mode, length, language } = c.req.param();
  const setup = length.length > 3 ? null : parseSetup(mode, length, language);
  return setup ? readPercentile(c.req.raw, c.env, setup, url(c)) : fail("not_found", 404);
});

api.get("/stats", (c) => readStats(c.req.raw, c.env));
api.get("/badges/rarity", (c) => readBadgeRarity(c.req.raw, c.env));

api.all("/profile", (c) => handleProfile(c.req.raw, c.env, url(c)));

api.get("/u/:name{[A-Za-z0-9_-]+}", (c) => readPublicProfile(c.req.raw, c.env, c.req.param("name")));

const NAME = ":name{[A-Za-z0-9_-]+}";
const friendCode = (c: AppContext): string | null => {
  const code = c.req.param("code")?.toUpperCase() ?? "";
  return FRIEND_CODE.test(code) ? code : null;
};

api.get("/friends", signedInRead, (c) => readFriends(c.env, c.var.user, url(c)));
api.all("/friends", methodNotAllowed);
api.post("/friends/requests", signedIn, (c) => requestFriend(c.req.raw, c.env, c.var.user));
api.all("/friends/requests", methodNotAllowed);
api.post(`/friends/requests/${NAME}/accept`, signedIn, (c) =>
  answerRequest(c.env, c.var.user, c.req.param("name"), true),
);
api.post(`/friends/requests/${NAME}/decline`, signedIn, (c) =>
  answerRequest(c.env, c.var.user, c.req.param("name"), false),
);
api.delete(`/friends/requests/${NAME}`, signedIn, (c) => withdrawRequest(c.env, c.var.user, c.req.param("name")));
api.post("/friends/code", signedIn, (c) => resetCode(c.env, c.var.user));
api.all("/friends/code", methodNotAllowed);
api.get("/friends/code/:code{[A-Za-z0-9]+}", (c) => {
  const code = friendCode(c);
  return code ? readCode(c.env, code) : fail("not_found", 404);
});
api.post("/friends/code/:code{[A-Za-z0-9]+}", signedIn, (c) => {
  const code = friendCode(c);
  return code ? joinByCode(c.env, c.var.user, code) : fail("not_found", 404);
});
api.delete(`/friends/${NAME}`, signedIn, (c) => unfriend(c.env, c.var.user, c.req.param("name")));

api.get("/live", signedInRead, (c) => connectLive(c.req.raw, c.env, url(c), c.var.user));
api.all("/live", methodNotAllowed);
api.post("/live/invite", signedIn, (c) => inviteFriend(c.req.raw, c.env, c.var.user));
api.all("/live/invite", methodNotAllowed);

api.post("/race", (c) => createRace(c.req.raw, c.env));
api.get("/race/:code{[A-Za-z0-9]+}", (c) => joinRace(c.req.raw, c.env, url(c), c.req.param("code").toUpperCase()));

function serverError(error: Error): Response {
  console.error(error);
  return fail("server_error", 500);
}

async function auth(c: AppContext, callback: boolean): Promise<Response> {
  const provider = c.req.param("provider") as Provider;
  return (await handleAuth(c.req.raw, c.env, provider, callback)) ?? fail("signin_off", 503);
}

const app = new Hono<AppEnv>({ getPath: rawPath });

app.onError(serverError);
app.notFound((c) => c.env.ASSETS.fetch(c.req.raw));

app.use(adminPageGate);
app.use(under("/u/", (c) => publicProfilePage(c.req.raw, c.env, url(c))));
app.use(under("/race/", (c) => racePage(c.req.raw, c.env, url(c))));
app.use(under("/friends/", (c) => friendsPage(c.req.raw, c.env, url(c))));
app.use(under("/api/", async (c) => api.fetch(c.req.raw, c.env, executionContext(c))));

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
