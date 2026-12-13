import SkapiError from '../main/error';
import { ensureKeyring, clearEncryptionState, encState, rewrapForPasswordChange, pruneKeyringWraps } from './encryption';
import {
    CognitoUserAttribute,
    CognitoUser,
    AuthenticationDetails,
    CognitoUserSession,
    CognitoIdToken,
    CognitoAccessToken,
    CognitoRefreshToken
} from '../cognito';
import {
    Form,
    UserProfile,
    FetchOptions,
    DatabaseResponse,
    UserAttributes,
    UserPublic,
    Ticket,
    TicketCondition,
    TicketAction,
    TicketConditionRow,
    TicketReceipt
} from '../Types';
import validator from '../utils/validator';
import { request } from '../utils/network';
import { MD5, extractFormData, fromBase62, parseUserAttributes } from '../utils/utils';

let cognitoUser: CognitoUser | null = null;

function map_ticket_obj(t): {
    ticket_id?: string;
    consume_id?: string;
    user_id?: string;
    is_test?: boolean;
    timestamp?: number;
    updated?: number;
    condition?: any;
    actions?: any;
    action?: any;
    count?: number;
    time_to_live?: number;
    description?: string;
    limit_per_user?: number | boolean;
    hash?: string;
    failed?: boolean;
} {
    let mapper = {
        "tkid": 'ticket_id',
        "cond": 'condition',
        "stmp": 'timestamp',
        "upd": 'updated',
        "acts": 'actions',
        "actn": 'action',
        "cnt": 'count',
        "ttl": 'time_to_live',
        'plch': 'placeholder',
        'hash': 'hash',
        'desc': 'description',
        'pmc': 'limit_per_user',
        'fail': 'failed',
        'rv': 'rules_version',
        'on': 'enabled',
        'qn': 'queued',
        'qdue': 'queued_due',
        'cc': 'concurrency',
        'cf': 'when_full',
        'cn': 'running',
        'ln': 'waiting',
        'sc': 'self_calling'
    }
    let new_obj = {};
    for (let k in t) {
        if (k === 'tkid') {
            let tkid = t[k].split('#');
            if (tkid.length === 1) {
                new_obj['ticket_id'] = tkid[0];
                continue;
            }
            new_obj['ticket_id'] = tkid[1];
            new_obj['consume_id'] = tkid[2];
            // "#<ticket_id>#<consume_id>#<user>": only the first three "#" delimit
            new_obj['user_id'] = tkid.slice(3).join('#');

            // last 4 characters are random chars
            let rand = tkid[2].slice(-4);
            new_obj["is_test"] = rand === ":CHK";

            if (!t.stmp) {
                let timestampStr = tkid[2].slice(0, -4);

                // check if timestampStr is a number string
                if (/^[0-9]+$/.test(timestampStr)) {
                    new_obj['timestamp'] = parseInt(timestampStr, 10);
                }
                else {
                    new_obj['timestamp'] = fromBase62(tkid[2].slice(0, -4));
                }
            }
        }
        else if (mapper[k]) {
            new_obj[mapper[k]] = t[k];
        }
        else {
            new_obj[k] = t[k];
        }
    }
    return new_obj;
}

// Resolves with the receipt (TicketReceipt), or with whatever a Respond action of the ticket
// answered: its `body` as sent, or the receipt again when it set none. `T` names that body.
// A ticket with a concurrency setting whose slots are all taken answers the receipt at once with
// `queued: true` and `position` (HTTP 202): the chain runs later, first in first out, and its
// Respond reaches nobody. With when_full "refuse" the call rejects with TICKET_BUSY (HTTP 429).
export async function consumeTicket<T = TicketReceipt>(params: {
    ticket_id: string;
    method: string; // GET | POST
    auth?: boolean;
    data?: {
        [key: string]: any;
    }
}): Promise<T> {
    if (!params?.ticket_id) {
        throw new SkapiError('Ticket ID is required.', { code: 'INVALID_PARAMETER' });
    }
    // The id becomes a path segment: "#", "!", "/" and "?" are reserved and would change the route.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(params.ticket_id)) {
        throw new SkapiError('Invalid "ticket_id". Use letters, digits, "_" and "-" (up to 64 chars, starting with a letter or digit).', { code: 'INVALID_PARAMETER' });
    }
    if (!params.method) {
        throw new SkapiError('Method is required. Should be either "GET" or "POST"', { code: 'INVALID_PARAMETER' });
    }

    let method = String(params.method).toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
        throw new SkapiError('Method should be either "GET" or "POST".', { code: 'INVALID_PARAMETER' });
    }

    let auth = !!params.auth;
    if (auth && method === 'GET') {
        throw new SkapiError('Signed-in consumption is POST only.', { code: 'INVALID_PARAMETER' });
    }

    await this.__connection;

    // The short routes carry only the service: the owner is looked up server side.
    // /tpa/ sends the user's token, /tp/ and /tg/ are open.
    let route = auth ? 'tpa' : method === 'GET' ? 'tg' : 'tp';
    let url = `https://${this.service.slice(0, 4)}.${this.customApiDomain}/${route}/${this.service}/${params.ticket_id}`;

    // ignoreService: the body (or query string) is the ticket's data root, so the
    // service/owner keys request() would otherwise merge in must not land in it.
    let body = await request.bind(this)(url, params.data || {}, { method, auth }, { ignoreService: true });

    // A return200 ticket answers a failed consumption with HTTP 200, so the status
    // says nothing: an error body always has "stage", a success body never does.
    if (body && typeof body === 'object' && body.stage) {
        throw new SkapiError(body.message, { code: body.code, cause: body });
    }

    // Only the receipt is a consumption row to map (a Respond's body is handed over as sent;
    // the check route answers a JSON string).
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.tkid !== 'string') {
        return body;
    }

    return map_ticket_obj(body) as any;
}

export async function getTickets(params: {
    ticket_id?: string;
    /** A log listing only ('#<ticket>#' or '@<ticket>#<consume id>#'): rows from this time on, in ms. */
    from?: number;
    /** A log listing only: rows up to this time, in ms. */
    to?: number;
}, fetchOptions?: FetchOptions): Promise<DatabaseResponse<any[]>> {
    await this.__connection;
    let tickets = await request.bind(this)('ticket', Object.assign({ exec: 'list' }, params || {}), { auth: true, fetchOptions });
    tickets.list = tickets.list.map(map_ticket_obj);
    return tickets;
}

// Project owner only. Deletes the ticket's log rows before `before` (default now; later than
// now is clipped to now) in the background over the next minutes. The remaining count and the
// per-user limits stay. Resolves with the time the backend applied.
export async function clearTicketLog(
    params: {
        ticket_id: string;
        /** Milliseconds since the epoch. Default: now. */
        before?: number;
    }
): Promise<{ message: string; ticket_id: string; before: number }> {
    if (!params?.ticket_id) {
        throw new SkapiError('Ticket ID is required.', { code: 'INVALID_PARAMETER' });
    }
    let before = params.before === undefined || params.before === null ? Date.now() : params.before;
    if (typeof before !== 'number' || !Number.isInteger(before) || before <= 0) {
        throw new SkapiError('"before" should be a time in milliseconds since the epoch.', { code: 'INVALID_PARAMETER' });
    }
    return request.bind(this)('register-ticket', { exec: 'clearlog', ticket_id: params.ticket_id, before }, { auth: true });
}

export async function getConsumedTickets(params: {
    ticket_id?: string;
}, fetchOptions?: FetchOptions): Promise<DatabaseResponse<any[]>> {
    await this.__connection;
    let tickets = await request.bind(this)('ticket', Object.assign({ exec: 'consumed' }, params || {}), { auth: true, fetchOptions });
    tickets.list = tickets.list.map(map_ticket_obj);
    return tickets;
}

// Project owner (or a Skapi super master) only. A registration is a full replace of the
// ticket; only its creation time survives. Used by the dashboard and the internal tool.
export async function registerTicket(
    params: {
        /** ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ */
        ticket_id: string;
        /** Up to 500 characters. */
        description?: string;
        /** false registers the ticket switched off (updateTicket() switches it later). Absent keeps the stored state; a new ticket is on. */
        enabled?: boolean;
        /** Key absent = keep the stored count (a first registration is then unlimited). null = unlimited. An int >= 0 = the remaining count. */
        count?: number | null;
        /** true or 1 = once per user, n = n times, false, 0 or null = unlimited. */
        limit_per_user?: boolean | number | null;
        /** Absolute expiry in ms since epoch, must be in the future. null = never. */
        time_to_live?: number | null;
        condition?: TicketCondition;
        /** At most 50 actions in the whole tree, nested at most 8 deep. [] is stored as none. Sent to the backend as written, so each act must be its short code (pstr, mail ...): the readable names are refused here. */
        actions?: TicketAction[];
        /** Legacy. Converted to `actions` on write, one action per key in this order: request, update_service, access_group, record_access. */
        action?: {
            access_group?: number;
            record_access?: string;
            request?: {
                url: string;
                method?: 'GET' | 'POST';
                headers?: {
                    [key: string]: string;
                };
                data?: Record<string, any>;
                params?: Record<string, any>;
                match?: TicketConditionRow[];
            };
            update_service?: { [key: string]: any };
        };
        /** Legacy `{ NAME: "<path>" }`. Converted to capture-only condition rows on write. */
        placeholder?: { [key: string]: string };
    }
): Promise<{ message: string; ticket: Ticket }> {
    let resp = await request.bind(this)('register-ticket', Object.assign({ exec: 'reg' }, params), { auth: true });
    // The ticket comes back as the raw issue row, the shape getTickets() maps.
    if (resp && typeof resp === 'object' && resp.ticket) {
        resp.ticket = map_ticket_obj(resp.ticket);
    }
    return resp;
}

export async function unregisterTicket(
    params: {
        ticket_id: string;
    }
): Promise<string> {
    return request.bind(this)('register-ticket', Object.assign({ exec: 'unreg' }, params), { auth: true });
}

// Project owner only. Switches a ticket on or off without touching its definition: off, it
// answers TICKET_DISABLED to every call and its queued runs are skipped (logged as skipped:
// disabled); on again, it runs as before. Resolves with the ticket as getTickets() lists it.
export async function updateTicket(
    params: {
        ticket_id: string;
        enabled: boolean;
    }
): Promise<{ message: string; ticket: any }> {
    if (!params?.ticket_id) {
        throw new SkapiError('"ticket_id" is required.', { code: 'INVALID_PARAMETER' });
    }
    if (typeof params.enabled !== 'boolean') {
        throw new SkapiError('"enabled" should be true or false.', { code: 'INVALID_PARAMETER' });
    }
    let resp = await request.bind(this)('register-ticket', { exec: 'update', ticket_id: params.ticket_id, enabled: params.enabled }, { auth: true });
    if (resp?.ticket) {
        resp.ticket = map_ticket_obj(resp.ticket);
    }
    return resp;
}

// Refresh a token that is merely ABOUT to expire, not only one that already has.
//
// Without a margin, a token with seconds left is handed out as valid — and a token
// is not always used at the moment it is fetched. A queued request carries it to a
// server that runs it minutes later, and a background job (indexing a large file)
// replays that same stored token for the whole run. Those are the calls that die of
// old age, holding a credential this client could trivially have refreshed first.
//
// An hour, because that is the scale of the work a token gets handed to, and it
// costs at most one extra refresh per token: the replacement is good for a day.
const TOKEN_REFRESH_SKEW_SECONDS = 60 * 60;

// The refresh getJwtToken() is waiting for, per instance. An app that fires several requests at
// once reaches the skew with all of them: without this each one refreshed the tokens on its own
// and each refresh ran the onUserUpdate listeners.
const tokenRefreshInFlight = new WeakMap<object, Promise<any>>();

// Counts the sign-outs of each instance: _out() adds one when it erases the session. A session
// read or refresh that started before a sign-out compares it before adopting its tokens, so a
// refresh still running when the user logged out cannot sign them back in.
const sessionEpoch = new WeakMap<object, number>();

// The Cognito username of each instance's sign-in when it was made with openIdLogin(), whose
// password the backend gives to the SDK and the app never sees. verifyCurrentPassword() does not
// check an app-given password for that sign-in (see there). Set when that sign-in succeeds, removed
// by any other sign-in, by loginWithToken() and by sign-out.
// `password`: only when record encryption is on and openIdLogin() signed in with the account's
// password (the older path), that password, for this sign-in only. Held in memory here and nowhere
// else (no storage, no device store, no log, never sent): unlockEncryption() and
// unlockEncryptionWithRecoveryCode() add a keyring wrap under it, so the next openIdLogin() opens
// the keyring without the recovery code (see openIdSignInPassword()).
const openIdSignInUser = new WeakMap<object, { username: string; password?: string }>();

// How long a request waits for a token refresh (2.7.0). The refresh is a plain fetch to the
// sign-in service, and a connection that stalls after a sleep instead of failing never
// settles: every request of the page then waited on it, outside any request timeout. Past
// this the waiting request fails with code TIMEOUT, the user stays signed in, and the next
// request starts a new refresh.
const TOKEN_REFRESH_TIME_LIMIT_MS = 15 * 1000;

export async function getJwtToken(options?: {
    /** Refresh now even when the token is not near its end (the server refused it). */
    force?: boolean;
}) {
    await this.__connection;
    // if (this.bearerToken) {
    //     return this.bearerToken;
    // }
    if (this.session) {
        const currentTime = Math.floor(Date.now() / 1000);
        const idToken = this.session.getIdToken();
        const idTokenExp = idToken.getExpiration();

        if (options?.force || idTokenExp < currentTime + TOKEN_REFRESH_SKEW_SECONDS) {
            this.log('request:requesting new token', null);
            try {
                let refreshing = tokenRefreshInFlight.get(this);
                if (!refreshing) {
                    let own: Promise<any> = authentication.bind(this)().getSession({ refreshToken: true })
                        .finally(() => {
                            // Only its own entry: a refresh that ran past the time limit was
                            // replaced by a newer one, which must stay shared.
                            if (tokenRefreshInFlight.get(this) === own) tokenRefreshInFlight.delete(this);
                        });
                    // Settled later with nobody waiting (past the limit): not an unhandled rejection.
                    own.catch(() => { });
                    refreshing = own;
                    tokenRefreshInFlight.set(this, refreshing);
                }
                let shared = refreshing;
                let timer: ReturnType<typeof setTimeout> | null = null;
                try {
                    await Promise.race([
                        shared,
                        new Promise((_, rej) => {
                            timer = setTimeout(() => {
                                // Stops sharing the stalled refresh, so the next request tries again.
                                if (tokenRefreshInFlight.get(this) === shared) tokenRefreshInFlight.delete(this);
                                rej(new SkapiError(`The sign-in token refresh did not answer within ${TOKEN_REFRESH_TIME_LIMIT_MS / 1000} seconds.`, { code: 'TIMEOUT' }));
                            }, TOKEN_REFRESH_TIME_LIMIT_MS);
                        }),
                    ]);
                }
                finally {
                    if (timer) clearTimeout(timer);
                }
                this.log('request:received new tokens', {
                    exp: this.session?.idToken?.payload?.exp,
                    currentTime,
                    expiresIn: idTokenExp - currentTime,
                    token: this.session?.accessToken?.jwtToken,
                    refreshToken: this.session?.refreshToken?.token
                });
            }
            catch (err) {
                this.log('request:new token error', err);
                if (err?.code === 'NETWORK_ERROR' || err?.code === 'TIMEOUT') {
                    throw err; // the user is still signed in; this request fails for lack of network, as any request would
                }
                throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
            }
        }
        else {
            this.log('request:tokens', {
                exp: this.session.idToken.payload.exp,
                currentTime,
                expiresIn: idTokenExp - currentTime,
                token: this.session.accessToken.jwtToken,
                refreshToken: this.session.refreshToken.token
            });
        }
        // this.bearerToken = this.session?.idToken?.jwtToken;
        return this.session?.idToken?.jwtToken;
    }
    else {
        this.log('request:no session', null);
        _out.bind(this)();
        throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
    }
}

function refreshSession(session, cognitoUser, signedOutMeanwhile: () => boolean) {
    return new Promise((res, rej) => {
        cognitoUser.refreshSession(session.getRefreshToken(), (refreshErr, refreshedSession) => {
            this.log('getSession:refreshSessionCallback', { refreshErr, refreshedSession });

            if (signedOutMeanwhile()) {
                // Neither adopted nor signed out again: the user already is.
                rej(new SkapiError('Current session does not exist.', { code: 'INVALID_REQUEST' }));
                return;
            }

            if (refreshErr) {
                if (refreshErr?.code === 'NetworkError') {
                    // The server never answered: that says nothing about the session, which is kept with its
                    // tokens as they are. The next request refreshes again; a realtime socket keeps reconnecting.
                    // Only an answer from the server (an expired or revoked refresh token, a deleted user) ends it.
                    this.log('getSession:refreshSessionCallback', 'network error: session kept');
                    rej(new SkapiError('Network error', { code: 'NETWORK_ERROR' }));
                    return;
                }
                _out.bind(this)();
                rej(refreshErr);
            }
            else if (refreshedSession.isValid()) {
                res(refreshedSession);
            }
            else {
                _out.bind(this)();
                rej(new SkapiError('Invalid session.', { code: 'INVALID_REQUEST' }));
            }
        });
    });
}

export function authentication() {
    if (!this.userPool) throw new SkapiError('User pool is missing', { code: 'INVALID_REQUEST' });

    const getUserProfile = (s: CognitoUserSession): UserProfile => {
        // get users updated attribute. From the session being adopted, which is the one the
        // Cognito user holds: logout() can clear the module's cognitoUser while a refresh runs.
        let attr = s.getIdToken().payload || null;

        // parse attribute structure: [ { Name, Value }, ... ]
        let user = parseUserAttributes(attr);
        this.log('normalized user attribute', user);
        this.__user = user;
        return user;
    };

    const getSession = async (option?: { skipUserUpdateEventTrigger?: boolean; refreshToken?: boolean; }): Promise<CognitoUserSession> =>
        new Promise((res, rej) => {
            // fetch session, updates user attributes
            this.log('getSession:option', option);
            let { refreshToken = false, skipUserUpdateEventTrigger = false } = option || {};
            if (refreshToken && skipUserUpdateEventTrigger) {
                skipUserUpdateEventTrigger = false;
            }

            // if (!this.bearerToken) {
            // Kept in a local as well: logout() sets the module's cognitoUser to null, and the
            // callbacks below may run after it did.
            const currentUser = cognitoUser = this.userPool.getCurrentUser();
            // }
            if (!currentUser) {
                this.log('getSession:cognitoUser', cognitoUser);
                // no user session. wasn't logged in.
                _out.bind(this)();
                rej(null);
                return;
            }

            const epoch = sessionEpoch.get(this) || 0;
            // True when the user signed out while this call waited on Cognito. A refresh has then
            // written its tokens back to storage: they are removed again, and the sign-in that
            // holds the storage now (one made after the sign-out) gets its own tokens back.
            const signedOutMeanwhile = () => {
                if ((sessionEpoch.get(this) || 0) === epoch) {
                    return false;
                }
                this.log('getSession', 'signed out while the session was read: not adopted');
                currentUser.signOut();
                if (cognitoUser?.getSignInUserSession()) {
                    cognitoUser.cacheTokens();
                }
                return true;
            };

            // Cognito refreshes a stored session that has expired before it answers. Its tokens
            // then differ from the stored ones, and refreshToken has nothing left to ask for.
            const storedIdToken = currentUser.storage.getItem(`${currentUser.keyPrefix}.${currentUser.username}.idToken`);

            let respond = (s: any) => {
                let sessionAttribute = s.getIdToken().payload;
                this.log('getSession:respond:sessionAttribute', sessionAttribute);

                if (sessionAttribute['custom:service'] !== this.service) {
                    this.log('getSession:respond', 'invalid service, signing out');
                    _out.bind(this)();
                    throw new SkapiError('Invalid session.', { code: 'INVALID_REQUEST' });
                }

                this.session = s;
                // The token the readers that prefer bearerToken (realtime, getFile, token
                // headers) send: always the session adopted here, never the one it replaced.
                this.bearerToken = s.getIdToken().getJwtToken();
                getUserProfile(s);
                if (!skipUserUpdateEventTrigger) {
                    this._runOnUserUpdateListeners(this.user);
                }
                return this.session;
            }

            currentUser.getSession((err: any, session: CognitoUserSession) => {
                this.log('getSession:getSessionCallback', { err, session });
                if (signedOutMeanwhile()) {
                    rej(new SkapiError('Current session does not exist.', { code: 'INVALID_REQUEST' }));
                    return;
                }
                if (!session) {
                    if (err?.code === 'NetworkError') {
                        // The stored tokens had expired and the refresh Cognito ran for them got no
                        // answer: the same rule as refreshSession(), the session is kept. On a page
                        // load nothing was signed in yet, so the listeners still hear the state the
                        // page starts with, as they would from _out().
                        this.log('getSession:getSessionCallback', 'network error: session kept');
                        if (!this.__user) {
                            this._runOnUserUpdateListeners(null);
                            this._runOnLoginListeners(null);
                        }
                        rej(new SkapiError('Network error', { code: 'NETWORK_ERROR' }));
                        return;
                    }
                    _out.bind(this)();
                    rej(new SkapiError('Current session does not exist.', { code: 'INVALID_REQUEST' }));
                    return;
                }

                if (err) {
                    refreshSession.bind(this)(session, currentUser, signedOutMeanwhile).then(r => res(respond(r))).catch(rej);
                    return;
                }

                const currentTime = Math.floor(Date.now() / 1000);
                const idToken = session.getIdToken();
                const idTokenExp = idToken.getExpiration();
                const isExpired = idTokenExp < currentTime;
                this.log('getSession:currentTime', currentTime);
                this.log('getSession:idTokenExp', idTokenExp);
                this.log('getSession:isExpired', isExpired);
                // if(this.bearerToken) {
                this.log('getSession:existingBearerToken', this.bearerToken);
                // bearerToken is set by respond(), from the session actually adopted: set here it
                // kept the token of a session about to be refreshed.
                // }
                // try refresh when invalid token
                // when on updateProfile, it will always refreshToken
                const refreshedByCognito = idToken.getJwtToken() !== storedIdToken;
                if (isExpired || (refreshToken && !refreshedByCognito) || !session.isValid()) {
                    refreshSession.bind(this)(session, currentUser, signedOutMeanwhile).then(r => res(respond(r))).catch(rej);
                }
                else {
                    try {
                        res(respond(session));
                    }
                    catch (err) {
                        rej(err);
                    }
                }
            });
        });

    const createCognitoUser = (un: string, raw?: boolean) => {
        let username = raw ? un : un.includes(this.service + '-') ? un : this.service + '-' + MD5.hash(un);

        return {
            cognitoUser: new CognitoUser({
                Username: username,
                Pool: this.userPool
            }),
            cognitoUsername: username
        };
    };

    // openIdProof: an OpenID sign-in by proof (openid-logger's openid_auth answer). `email` is then
    // the full Cognito username, `password` is null, and Cognito CUSTOM_AUTH is used instead of SRP.
    const authenticateUser = (email: string, password: string, raw: boolean = false, is_openid: boolean = false, openIdProof?: string): Promise<UserProfile> => {
        return new Promise((res, rej) => {
            this.__request_signup_confirmation = null;
            this.__disabledAccount = null;

            // Cognito accepted the password, but reading the session back failed (nothing
            // stored, a token for another project, a failed refresh). Without this the
            // login promise never settled. getSession() has already signed out where it
            // had to; it rejects with null when there is no stored user, so that case is
            // given the same error getSession() uses for a missing session. Attached as
            // the second argument of then() on purpose: an error thrown by the app's own
            // login listener after a good sign-in must not turn into a login failure.
            const sessionFailed = (err: any) => {
                rej(err || new SkapiError('Current session does not exist.', { code: 'INVALID_REQUEST' }));
            };

            // The app's onLogin and onUserUpdate listeners, told of a sign-in that has succeeded.
            // An error one of them throws is the app's own: it is reported on the console, and
            // login() and verifyMFA() still settle with the user instead of hanging or failing.
            const runSignInListeners = () => {
                // Every successful sign-in comes through here, so it is where the sign-in's kind is noted.
                if (is_openid) {
                    // The password only on the password path with record encryption on (none on the proof path).
                    openIdSignInUser.set(this, (encState.call(this) && password && !openIdProof) ? { username, password } : { username });
                }
                else {
                    openIdSignInUser.delete(this);
                }
                try {
                    this._runOnLoginListeners(this.user);
                } catch (err) {
                    console.error(err);
                }
                try {
                    this._runOnUserUpdateListeners(this.user);
                } catch (err) {
                    console.error(err);
                }
            };

            let initUser = createCognitoUser(email, raw);
            let username = initUser.cognitoUsername;
            let authenticationDetails = new AuthenticationDetails({
                Username: username,
                Password: password
            });

            // A new sign-in replaces any sign-in still waiting for an authenticator code.
            this.__pending_mfa = null;

            // Authenticator app (TOTP) MFA. When the account has it turned on, Cognito answers the
            // password step with a SOFTWARE_TOKEN_MFA challenge instead of tokens. The sign-in is
            // parked in memory (never in storage: it holds the password closure that the encryption
            // keyring needs) and login() rejects with MFA_REQUIRED; verifyMFA() then sends the code
            // and runs `finish`, the same success steps the password-only sign-in runs. Cognito keeps
            // the challenge open for 3 minutes. SMS MFA is never offered by this SDK.
            const mfaChallengeCallbacks = (target: CognitoUser, finish: () => Promise<UserProfile>) => {
                const parkForCode = () => {
                    this.__pending_mfa = { cognitoUser: target, finish };
                    rej(new SkapiError('A code from the authenticator app is required to sign in. Call verifyMFA() with the code.', { code: 'MFA_REQUIRED' }));
                };
                const smsRefused = () => {
                    rej(new SkapiError('Sign-in codes by SMS are not supported.', { code: 'INVALID_REQUEST' }));
                };
                return {
                    totpRequired: parkForCode,
                    mfaRequired: smsRefused,
                    selectMFAType: () => {
                        (target as any).sendMFASelectionAnswer('SOFTWARE_TOKEN_MFA', {
                            totpRequired: parkForCode,
                            mfaRequired: smsRefused,
                            onFailure: (err: any) => rej(cognitoErrorParser(err).parsed)
                        });
                    },
                    mfaSetup: () => {
                        rej(new SkapiError('The account must set up an authenticator app before signing in.', { code: 'INVALID_REQUEST' }));
                    }
                };
            };

            const passwordSignIn = {
                ...mfaChallengeCallbacks(initUser.cognitoUser, async () => {
                    await getSession({ skipUserUpdateEventTrigger: true });
                    this.__disabledAccount = null;
                    if (encState.call(this)) {
                        try {
                            await ensureKeyring.bind(this)(password);
                        } catch (err) {
                            this.log('encryption:ensureKeyring:failed', err);
                        }
                    }
                    runSignInListeners();
                    return this.user;
                }),
                newPasswordRequired: (userAttributes, requiredAttributes) => {
                    this.__disabledAccount = null;
                    this.__request_signup_confirmation = username;
                    if (userAttributes['custom:signup_ticket'] === 'PASS' || userAttributes['custom:signup_ticket'] === 'MEMBER' || userAttributes['custom:signup_ticket'] === 'OIDPASS') {
                        // auto confirm - (setting password from admin created account)
                        initUser.cognitoUser.completeNewPasswordChallenge(password, {}, {
                            // Both successes below run the same steps as the password-only
                            // sign-in: the account is signed in now, so it no longer waits for a
                            // signup confirmation, and the login listeners hear of it.
                            ...mfaChallengeCallbacks(initUser.cognitoUser, async () => {
                                cognitoUser = initUser.cognitoUser;
                                await getSession({ skipUserUpdateEventTrigger: true });
                                this.__request_signup_confirmation = null;
                                if (encState.call(this)) {
                                    try {
                                        await ensureKeyring.bind(this)(password);
                                    } catch (err) {
                                        this.log('encryption:ensureKeyring:failed', err);
                                    }
                                }
                                runSignInListeners();
                                return this.user;
                            }),
                            onSuccess: _ => {
                                cognitoUser = initUser.cognitoUser;
                                getSession({ skipUserUpdateEventTrigger: true }).then(async session => {
                                    this.__request_signup_confirmation = null;
                                    if (encState.call(this)) {
                                        try {
                                            await ensureKeyring.bind(this)(password);
                                        } catch (err) {
                                            this.log('encryption:ensureKeyring:failed', err);
                                        }
                                    }
                                    runSignInListeners();
                                    res(this.user);
                                }, sessionFailed);
                            },
                            onFailure: (err: any) => {
                                rej(new SkapiError(err.message || 'Failed to authenticate user.', { code: err.code }));
                            }
                        });
                    }
                    else {
                        // legacy method... will be deprecated
                        rej(new SkapiError("User's signup confirmation is required.", { code: 'SIGNUP_CONFIRMATION_NEEDED' }));
                    }
                },
                onSuccess: _ => getSession({ skipUserUpdateEventTrigger: true }).then(async _ => {
                    this.__disabledAccount = null;
                    // Login is the one moment the plaintext password exists on
                    // the client, so it is the only place a password-derived key
                    // can be built. Must never reject the login: a failure here
                    // leaves the session locked and unlockEncryption() can retry.
                    if (encState.call(this)) {
                        try {
                            await ensureKeyring.bind(this)(password);
                        } catch (err) {
                            this.log('encryption:ensureKeyring:failed', err);
                        }
                    }
                    runSignInListeners();
                    res(this.user);
                }, sessionFailed),
                onFailure: (err: any) => {
                    let error = [];
                    let { parsed, code } = cognitoErrorParser(err);
                    let cognitoMessage = typeof err?.message === 'string' ? err.message : '';

                    if (code === "NotAuthorizedException") {
                        if (cognitoMessage.includes("User is disabled.")) {
                            this.__disabledAccount = username;
                            error = ['This account is disabled.', 'USER_IS_DISABLED'];
                        }

                        else {
                            if (is_openid) {
                                error = ['The account already exists.', 'ACCOUNT_EXISTS'];
                            }
                            else {
                                error = ['Incorrect username or password.', 'INCORRECT_USERNAME_OR_PASSWORD'];
                            }
                        }
                    }
                    else if (code === "UserNotFoundException") {
                        error = ['Incorrect username or password.', 'INCORRECT_USERNAME_OR_PASSWORD'];
                    }
                    else if (code === "UserNotConfirmedException") {
                        this.__request_signup_confirmation = username;
                        error = ["User's signup confirmation is required.", 'SIGNUP_CONFIRMATION_NEEDED'];
                    }
                    else if (code === "TooManyRequestsException" || code === "LimitExceededException") {
                        error = ['Too many attempts. Please try again later.', 'REQUEST_EXCEED'];
                    }

                    if (parsed.code === 'SIGNUP_CONFIRMATION_NEEDED') {
                        this.__request_signup_confirmation = username;
                    }

                    if (error.length) {
                        let errCode = error[1];
                        let errMsg = error[0];

                        // "#INVALID_REQUEST: The account has been blacklisted."
                        // "#NOT_EXISTS: The account does not exist."
                        // "#SIGNUP_CONFIRMATION_NEEDED": The account signup needs to be confirmed."
                        // "#ACCOUNT_EXISTS": The account already exists."

                        rej(new SkapiError(errMsg, { code: errCode, cause: err }));
                    }
                    else {
                        rej(parsed);
                    }

                    return;
                }
            };

            if (!openIdProof) {
                initUser.cognitoUser.authenticateUser(authenticationDetails, passwordSignIn);
                return;
            }

            // OpenID sign-in by proof: no password reaches the client. Cognito CUSTOM_AUTH asks one
            // CUSTOM_CHALLENGE (type 'skapi_openid_proof'), answered with the short-lived proof that
            // openid-logger gave. Cognito then answers with the tokens, or with a SOFTWARE_TOKEN_MFA
            // challenge that is parked like the password sign-in's. The proof is short-lived (5 minutes):
            // it is sent once and never kept. There is no password, so the encryption keyring is not touched
            // (openIdLogin() takes the password path when encryption is on).
            const openIdRefused = (err?: any) => new SkapiError('The OpenID sign-in could not be completed. Please try again.', { code: 'INVALID_REQUEST', cause: err });
            const finishOpenId = async () => {
                await getSession({ skipUserUpdateEventTrigger: true });
                this.__disabledAccount = null;
                this.__request_signup_confirmation = null;
                runSignInListeners();
                return this.user;
            };
            let proofSent = false;
            const openIdSignIn = {
                ...mfaChallengeCallbacks(initUser.cognitoUser, finishOpenId),
                customChallenge: (challengeParameters: any) => {
                    // A second challenge, or one of another kind, is not answered with the proof.
                    if (proofSent || (challengeParameters?.type !== undefined && challengeParameters.type !== 'skapi_openid_proof')) {
                        rej(openIdRefused());
                        return;
                    }
                    proofSent = true;
                    initUser.cognitoUser.sendCustomChallengeAnswer(openIdProof, openIdSignIn);
                },
                // There is no password here to finish a NEW_PASSWORD_REQUIRED challenge with, so the
                // sign-in is refused (the password path finishes it for admin created accounts).
                newPasswordRequired: () => {
                    rej(openIdRefused());
                },
                onSuccess: () => {
                    finishOpenId().then(res, sessionFailed);
                },
                onFailure: (err: any) => {
                    let code = cognitoErrorParser(err).code;
                    let cognitoMessage = typeof err?.message === 'string' ? err.message : '';
                    // A refused or expired proof. Never INCORRECT_USERNAME_OR_PASSWORD: there is no
                    // password, and the app can only start the OpenID sign-in again.
                    if ((code === 'NotAuthorizedException' && !cognitoMessage.includes('User is disabled.')) || code === 'UserNotFoundException') {
                        rej(openIdRefused(err));
                        return;
                    }
                    // Disabled account, signup confirmation, PreAuthentication refusals, too many requests.
                    passwordSignIn.onFailure(err);
                }
            };
            initUser.cognitoUser.initiateAuth(new AuthenticationDetails({ Username: username }), openIdSignIn);
        });
    };

    const signup = (username: string, password: string, attributes: CognitoUserAttribute[]) => {
        return new Promise((res, rej) => {
            this.userPool.signUp(username, password, attributes, null, (err, result) => {
                if (err) {
                    let { parsed, code } = cognitoErrorParser(err);
                    let error = [];
                    if (code === 'UsernameExistsException') {
                        error = ['The account already exists.', 'EXISTS'];
                    }
                    else if (code === 'InvalidPasswordException') {
                        error = ['Invalid password. Password must be at least 6 characters.', 'INVALID_PARAMETER'];
                    }
                    else if (code === 'InvalidParameterException') {
                        error = [parsed.message || 'Invalid parameter.', 'INVALID_PARAMETER'];
                    }
                    else if (code === 'TooManyRequestsException' || code === 'LimitExceededException') {
                        error = ['Too many attempts. Please try again later.', 'REQUEST_EXCEED'];
                    }
                    else if (code === 'CodeDeliveryFailureException') {
                        error = ['Failed to deliver verification code.', 'CODE_DELIVERY_FAILURE'];
                    }
                    else if (code === 'UserLambdaValidationException') {
                        // The pre_signup trigger refuses a login ID that already signs in
                        // another account (an e-mail held as a username account's e-mail
                        // alias) with "#EXISTS: ...". That is the same condition Cognito
                        // itself reports as UsernameExistsException, so it keeps code EXISTS
                        // instead of turning into INVALID_REQUEST. Every other trigger
                        // refusal is still INVALID_REQUEST.
                        error = [parsed.message || 'Signup validation failed.', parsed.code === 'EXISTS' ? 'EXISTS' : 'INVALID_REQUEST'];
                    }

                    if (error.length) {
                        rej(new SkapiError(error[0], { code: error[1], cause: err }));
                    } else {
                        rej(parsed);
                    }

                    return;
                }
                res(result);
                return;
            });
        })
    }

    return {
        getSession,
        authenticateUser,
        createCognitoUser,
        signup
    };
}
function cognitoErrorParser(err) {
    let original_code = typeof err?.code === 'string' && err.code.trim() ? err.code.trim() : 'ERROR';

    let raw_message =
        typeof err?.message === 'string'
            ? err.message
            : (typeof err === 'string' ? err : 'An error occurred.');

    let err_msg = (raw_message || 'An error occurred.').trim();
    if (!err_msg) {
        err_msg = 'An error occurred.';
    }

    // format: random text, #ERROR_CODE: Error message.
    let custom = err_msg.match(/#([A-Za-z0-9_]+)\s*:\s*([\s\S]+)/);
    let err_code = custom?.[1]?.trim() || original_code;
    let err_msg_custom = custom?.[2]?.trim() || err_msg;

    return {
        parsed: new SkapiError(err_msg_custom, { code: err_code, cause: err }),
        code: original_code,
    }
}
export async function getProfile(options?: { refreshToken: boolean; }): Promise<UserProfile | null> {
    await this.__authConnection;
    let refreshToken = options?.refreshToken || false;
    if (!refreshToken) {
        return this.user;
    }
    try {
        // Always trigger live session refresh if refreshToken is true
        await authentication.bind(this)().getSession(Object.assign({ skipUserUpdateEventTrigger: !refreshToken, refreshToken }, options));
        return this.user;
    } catch (err) {
        return null;
    }
}

/**
 * OpenID sign-in. No password reaches the app: the backend checks the provider's token and the
 * account and answers with a short-lived sign-in proof (5 minutes, one account); the SDK answers
 * Cognito's CUSTOM_AUTH challenge with that proof, and Cognito issues the tokens to the app.
 * With record encryption on (the encryption keyring needs the password), and for an account with
 * an authenticator app (Cognito asks for the code only in a password sign-in: MFA_REQUIRED, then
 * verifyMFA()), the backend keeps the previous sign-in: it gives the account's password to the SDK
 * and the SDK signs in with it. Older backends answer the same way. An account with both a password
 * of its own and an authenticator app is refused by the backend with INVALID_REQUEST.
 * Rejects with ACCOUNT_EXISTS when the account already exists and merge was not asked.
 */
export async function openIdLogin(params: {
    token: string;
    id: string;
    /**
     * Merges this OpenID identity into the existing account whose ORIGINAL login
     * ID (its username, or the e-mail it was created with when it has none) is
     * this OpenID account's login ID. `true` merges; an array of OpenID attribute
     * names also copies those attributes to the account. Merging replaces the
     * account's password and signs the account out on every device. When the
     * account's e-mail is not the e-mail the OpenID provider shares, the account's
     * e-mail stops counting as verified (the user can verify it again once signed
     * in). After a merge the user can give the account a password of their own
     * with a password reset (forgotPassword(), then resetPassword()).
     *
     * Never merges through an e-mail login alias: when this OpenID account's login
     * ID reaches an account only through its e-mail login (an account created with
     * a username, or one whose e-mail was changed to it), openIdLogin() fails with
     * EXISTS, with or without merge.
     */
    merge?: boolean | string[];
    template?: {
        /** message_id of the template to use for the welcome e-mail (sent the first time this OpenID user account is created). */
        welcome?: string;
    };
}): Promise<{ userProfile: UserProfile; openid: { [attribute: string]: string } }> {
    await this.__connection;

    params = validator.Params(params, {
        token: 'string',
        id: 'string',
        merge: v => {
            if (v === undefined) return false;
            if (typeof v === 'string') {
                return [v]
            }
            if (Array.isArray(v)) {
                for (let item of v) {
                    if (typeof item !== 'string') {
                        throw new SkapiError('"merge" array items should be type: <string>.', { code: 'INVALID_PARAMETER' });
                    }
                }
            }
            if (typeof v !== 'boolean' && !Array.isArray(v)) {
                throw new SkapiError('"merge" should be type: <boolean | string[]>.', { code: 'INVALID_PARAMETER' });
            }
            return v;
        },
        template: (v: { welcome?: string }) => {
            if (typeof v !== 'object' || v === null) {
                throw new SkapiError('"template" should be type: <object>.', { code: 'INVALID_PARAMETER' });
            }
            if (v.welcome !== undefined) {
                if (typeof v.welcome !== 'string' || !v.welcome) {
                    throw new SkapiError('"template.welcome" should be a non-empty <string> (template message_id).', { code: 'INVALID_PARAMETER' });
                }
            }
            return v;
        }
    });

    let payload: any = { token: params.token, id: params.id, merge: params.merge };
    if ((params as any).template?.welcome) {
        payload.template_welcome = (params as any).template.welcome;
    }
    // Asks for a sign-in proof instead of the account's password. Not with record encryption on:
    // an OpenID user's encryption keyring is wrapped under that password, so the password path
    // below must run for the keyring to unlock.
    if (!encState.call(this)) {
        payload.custom_auth = true;
    }

    // ACCOUNT_EXISTS (the account exists and merge was not asked) comes back as the server's error.
    let oplog;
    try {
        oplog = await request.bind(this)("openid-logger", payload);
    }
    catch (err: any) {
        // Older backends do not know custom_auth and refuse the key ('Key "custom_auth" is invalid.').
        // Send once more without it: the answer is then the password path below.
        let msg = String(err?.message || '').toLowerCase();
        if (payload.custom_auth && err?.code === 'INVALID_REQUEST' && msg.includes('custom_auth') && msg.includes('invalid')) {
            delete payload.custom_auth;
            oplog = await request.bind(this)("openid-logger", payload);
        }
        else {
            throw err;
        }
    }

    if (oplog?.openid_auth) {
        // { username: full Cognito username, proof }: signed in with Cognito CUSTOM_AUTH. The proof
        // lives 5 minutes, so it is used now and not kept anywhere.
        let { username, proof } = oplog.openid_auth;
        return { userProfile: await authentication.bind(this)().authenticateUser(username, null, true, true, proof), openid: oplog.openid };
    }

    // Older backends, and accounts the server keeps on the password path: "<suffix>#<password>".
    let logger = oplog.logger.split('#');
    let username = this.service + '-' + logger[0];
    let password = logger[1];

    return { userProfile: await authentication.bind(this)().authenticateUser(username, password, true, true), openid: oplog.openid };
}

// Get user info from base64 encoded token
function decodeBase64Utf8(base64: string): string {
    const root = typeof globalThis !== 'undefined' ? (globalThis as any) : undefined;

    if (root?.Buffer) {
        return root.Buffer.from(base64, 'base64').toString('utf8');
    }

    if (typeof atob === 'function') {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }

        if (typeof TextDecoder !== 'undefined') {
            return new TextDecoder().decode(bytes);
        }

        return binary;
    }

    throw new Error('No base64 decoder available in this environment');
}

function getUserFromToken(accessToken) {
    // JWT has 3 parts: header.payload.signature
    const parts = accessToken.split('.');
    if (parts.length !== 3) {
        throw new Error('Invalid JWT format');
    }

    // Decode the payload (second part) - use base64url decoding
    const payload = parts[1];
    // Replace base64url chars with standard base64 chars
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = decodeBase64Utf8(base64);
    const userData = JSON.parse(decoded);
    return userData;
}

export async function loginWithToken(params: {
    idToken: string;
    accessToken?: string;
    refreshToken?: string;
}): Promise<UserProfile> {
    await this.__authConnection;
    this.log('loginWithToken:params', params);
    params = validator.Params(params, {
        idToken: 'string',
        accessToken: 'string',
        refreshToken: 'string'
    }, ['idToken']);

    // Store the bearer token for authenticated requests
    const idTokenPayload = getUserFromToken(params.idToken);
    this.log('loginWithToken:idTokenPayload', idTokenPayload);
    // Validate the token belongs to this service
    if (idTokenPayload['custom:service'] !== this.service) {
        throw new SkapiError('Token does not belong to this service.', { code: 'INVALID_REQUEST' });
    }

    // Check if token is expired
    const currentTime = Math.floor(Date.now() / 1000);
    if (idTokenPayload.exp && idTokenPayload.exp < currentTime) {
        throw new SkapiError('Token has expired.', { code: 'INVALID_REQUEST' });
    }

    // The readers that prefer bearerToken (realtime, getFile, token headers) send this token,
    // not one left by an earlier sign-in. A refresh later replaces it with the adopted session's.
    this.bearerToken = params.idToken;
    // Not an openIdLogin() sign-in: verifyCurrentPassword() checks the password the app gives.
    openIdSignInUser.delete(this);
    // Parse user attributes from the token payload
    this.__user = parseUserAttributes(idTokenPayload);

    this.session = null;

    if (params.accessToken && params.refreshToken) {
        try {
            this.session = new CognitoUserSession({
                IdToken: new CognitoIdToken({ IdToken: params.idToken }),
                AccessToken: new CognitoAccessToken({ AccessToken: params.accessToken }),
                RefreshToken: new CognitoRefreshToken({ RefreshToken: params.refreshToken })
            });

            this.log('loginWithToken:session', this.session);
            this.log('loginWithToken:CognitoUser', CognitoUser);
            this.log('loginWithToken:userPool', this.userPool);
            // Restore cognitoUser in memory for Node.js/server context
            if (CognitoUser && this.userPool) {
                this.log('loginWithToken:cognito:username', idTokenPayload['cognito:username']);
                let up = {
                    Username: idTokenPayload['cognito:username'],
                    Pool: this.userPool
                }
                this.log('loginWithToken:cognitoUserParams', up);
                cognitoUser = new CognitoUser(up);
                cognitoUser.setSignInUserSession(this.session);
                this.log('loginWithToken:cognitoUserRestored', {
                    cognitoUserType: typeof cognitoUser,
                    cognitoUserKeys: Object.keys(cognitoUser || {}),
                    cognitoUser
                });
            }
        }
        catch (err: any) {
            // Enhanced error logging: log all property names, symbols, and descriptors
            this.log('loginWithToken:err', err);
            try {
                this.log('loginWithToken:err:stringified', JSON.stringify(err));
            } catch (e) {
                this.log('loginWithToken:err:stringifyFail', String(err));
            }
            try {
                const keys = Object.keys(err || {});
                const symbols = Object.getOwnPropertySymbols ? Object.getOwnPropertySymbols(err || {}) : [];
                const descriptors = Object.getOwnPropertyDescriptors ? Object.getOwnPropertyDescriptors(err || {}) : {};
                this.log('loginWithToken:createSessionError:allKeys', { keys, symbols, descriptors });
            } catch (e) {
                this.log('loginWithToken:createSessionError:allKeysFail', String(e));
            }
        }
    }

    this._runOnLoginListeners(this.user);
    this._runOnUserUpdateListeners(this.user);

    return this.user;
}

export async function checkAdmin() {
    await this.__connection;
    if (!this.__user) {
        // Signed out: nothing to sign out. Calling logout() here (as it did until 2026-11-18) ran on every
        // signed-out getRecords, getNewsletters and admin call: it erased the paging history and
        // cache (fetchMore always went back to page 1), fired onLogin(null) / onUserUpdate(null)
        // each time, and signed out the module's Cognito user, which can be a login in progress.
        return false;
    }

    if (this.__user.service === this.service) {
        return this.__user.owner === this.host;
    }

    // A user of another project (getSession and loginWithToken already refuse one): signed out.
    await logout.bind(this)();
    return false;
}

// ---------------------------------------------------------------------------
// Anonymous accounts (anonymousLogin()).
//
// A temporary account the backend creates with no e-mail and a random password nobody keeps
// (record stack, /anonymous-login). It lives while a page holds its session: this keep-alive
// moves the account's expiry to now + 30 minutes on every beat (/anonymous-session), and the
// backend deletes the account 30 minutes after the last one. A beat every 10 minutes leaves two
// missed beats of margin; a background tab's timers are slowed to once a minute, well inside.
// One timer per module, as the SDK holds one Cognito session at a time (cognitoUser above).
// ---------------------------------------------------------------------------
const ANONYMOUS_KEEPALIVE_MS = 10 * 60 * 1000;
let anonymousKeepAliveTimer: any = null;
let lastAnonymousBeat = 0; // when the server last confirmed the account
let anonymousOwner: any = null; // the instance whose anonymous session the page events below check

/*
    A phone freezes a background tab's timers outright, and a laptop asleep runs none, so the
    10-minute beat can miss the 30-minute window while the page stays open. When the page comes
    back (visible again, back online, restored from the back-forward cache) the account is checked
    at once, so a swept one is signed out right away instead of at the next beat, up to 10 minutes on.
*/
const ANONYMOUS_RECHECK_MS = 60 * 1000; // a return within a minute of the last confirmation needs no check
let anonymousPageEvents = false;

function onPageBack() {
    if (anonymousOwner && (typeof document === 'undefined' || !document.hidden)) {
        checkAnonymousSession.bind(anonymousOwner)(ANONYMOUS_RECHECK_MS).catch(() => null);
    }
}

function watchPageReturn() {
    if (anonymousPageEvents || typeof window === 'undefined' || typeof window.addEventListener !== 'function' || (window as any)._runningInNodeJS) {
        return;
    }
    anonymousPageEvents = true;
    window.addEventListener('visibilitychange', onPageBack);
    window.addEventListener('online', onPageBack);
    window.addEventListener('pageshow', onPageBack);
}

function stopAnonymousKeepAlive() {
    if (anonymousKeepAliveTimer) {
        clearInterval(anonymousKeepAliveTimer);
        anonymousKeepAliveTimer = null;
    }
    anonymousOwner = null;
    lastAnonymousBeat = 0;
}

/**
 * Confirms that the current anonymous account still exists, with one keep-alive beat, unless the
 * server confirmed it less than `maxAge` milliseconds ago. A swept account is signed out by the
 * beat (`skapi.user` becomes null and the login listeners run with null). Resolves either way;
 * does nothing for a regular account or no account.
 */
export async function checkAnonymousSession(maxAge: number = 0): Promise<void> {
    if (!this.__user?.anonymous) {
        return;
    }
    if (lastAnonymousBeat && Date.now() - lastAnonymousBeat < maxAge) {
        return;
    }
    return anonymousKeepAlive.bind(this)();
}

async function anonymousKeepAlive(): Promise<void> {
    if (!this.__user?.anonymous) {
        stopAnonymousKeepAlive();
        return;
    }

    try {
        await request.bind(this)('anonymous-session', {}, { auth: true });
        lastAnonymousBeat = Date.now();
    }
    catch (err: any) {
        if (err?.code === 'NOT_EXISTS') {
            // The account is gone (swept after 30 minutes without a beat, or deleted by an
            // admin): the session is over. The page can call anonymousLogin() again.
            this.log('anonymousKeepAlive:account gone, signing out', err);
            await _out.bind(this)();
            return;
        }
        // offline, a server error: the next beat tries again
        this.log('anonymousKeepAlive:failed', err);
    }
}

/**
 * Starts (or restarts) the keep-alive of the current anonymous session. When `beatNow` is true
 * the first beat is fired at once and its promise is returned, so a caller that needs to know
 * whether the restored account is still alive (verifyAnonymousSession) can await that one beat
 * rather than forcing a token refresh. The beat uses the stored token as it is, so for a session
 * whose token has not expired it costs one `/anonymous-session` round trip and no Cognito call;
 * it signs the session out when the server answers NOT_EXISTS.
 */
export function startAnonymousKeepAlive(beatNow: boolean = false): Promise<void> | void {
    const confirmed = anonymousOwner === this ? lastAnonymousBeat : 0;
    stopAnonymousKeepAlive();
    anonymousOwner = this;
    lastAnonymousBeat = beatNow ? 0 : (confirmed || Date.now()); // a fresh login or a running session counts as confirmed
    watchPageReturn();

    anonymousKeepAliveTimer = setInterval(() => {
        anonymousKeepAlive.bind(this)();
    }, ANONYMOUS_KEEPALIVE_MS);

    // never keeps a Node process alive on its own
    if (typeof anonymousKeepAliveTimer?.unref === 'function') {
        anonymousKeepAliveTimer.unref();
    }

    if (beatNow) {
        return anonymousKeepAlive.bind(this)();
    }
}

/**
 * Awaits the restore-time liveness check of a brought-back anonymous session and returns the
 * resulting profile, or the current profile when there is nothing anonymous to verify.
 *
 * On a page load the constructor starts one keep-alive beat for a restored anonymous session and
 * parks its promise on `__anonymousVerified` (it cannot be awaited inside the constructor, because
 * the beat awaits `__connection` which awaits `__authConnection`, so awaiting it there would
 * deadlock). This method awaits that already-in-flight beat from outside that chain. If the server
 * swept the account the beat has signed it out, so this resolves to null and the caller can make a
 * fresh account. No Cognito refresh is forced, so a swept account no longer triggers the Cognito
 * client's retry of a doomed refresh.
 */
export async function verifyAnonymousSession(): Promise<UserProfile | null> {
    await this.__connection;
    if (this.__anonymousVerified) {
        try { await this.__anonymousVerified; } catch (err) { this.log('verifyAnonymousSession', err); }
    }
    return this.user;
}

/**
 * Refuses what a temporary account may not do (owner decision 2026-10-23): edit its profile,
 * change or reset its password, verify an e-mail or a phone number, subscribe to newsletters,
 * or disable itself. The backend refuses the same operations by the account's username.
 */
export function refuseAnonymous(what: string) {
    if (this.__user?.anonymous) {
        throw new SkapiError(`Anonymous accounts cannot ${what}.`, { code: 'INVALID_REQUEST' });
    }
}

export async function anonymousLogin(): Promise<UserProfile> {
    await this.__authConnection;

    if (this.__user) {
        if (this.__user.anonymous) {
            // the page already holds a temporary account: keep it
            startAnonymousKeepAlive.bind(this)();
            return this.user;
        }
        throw new SkapiError('A user is already logged in. Log out first.', { code: 'INVALID_REQUEST' });
    }

    // { username, password }: the backend creates the account and hands its credentials out
    // once. The login below is the ordinary one, so the session is stored and refreshed like any
    // other, and the password is never needed again.
    let credentials = await request.bind(this)('anonymous-login', null);

    let profile = await authentication.bind(this)().authenticateUser(credentials.username, credentials.password, true);

    startAnonymousKeepAlive.bind(this)();

    return profile;
}

export async function _out(global: boolean = false) {
    let toReturn = null;
    let globalSignOutError = null;

    stopAnonymousKeepAlive();
    this.__anonymousVerified = null;
    this.__pending_mfa = null;

    if (cognitoUser) {
        if (global) {
            toReturn = (async () => {
                // GlobalSignOut sends the access token as it is, so a session left idle past its
                // expiry was refused with "User is not authenticated". The tokens are refreshed
                // first, as for every other call made with them.
                await getJwtToken.bind(this)();
                return new Promise((res, rej) => {
                    cognitoUser.globalSignOut({
                        onSuccess: (result: any) => {
                            this.log('globalSignOut:success', result);
                            res(result);
                        },
                        onFailure: (err: any) => {
                            this.log('globalSignOut:error', err);
                            rej(err);
                        }
                    });
                });
            })();
        }
        else {
            cognitoUser.signOut();
        }
    }

    clearEncryptionState.bind(this)();

    let to_be_erased = {
        'session': null,
        '__startKeyHistory': {},
        '__cached_requests': {},
        '__user': null,
        'bearerToken': ''
    };

    if (toReturn) {
        try {
            toReturn = await toReturn;
        }
        catch (err) {
            if (!this.session) {
                // The refresh was refused and has already signed out (listeners included).
                throw err;
            }
            // The other devices could not be signed out (no network, a refused call). This one
            // still is, as logout() asked, and the caller gets the error after: half of it done
            // (keys and keep-alive gone, session and tokens kept) helped nobody.
            globalSignOutError = err;
            toReturn = null;
            cognitoUser?.signOut();
        }
    }

    for (let k in to_be_erased) {
        this[k] = to_be_erased[k];
    }
    // A refresh still running from before this point is not adopted (see sessionEpoch).
    sessionEpoch.set(this, (sessionEpoch.get(this) || 0) + 1);
    openIdSignInUser.delete(this);

    // The Cognito user goes with its session: calls that check it (verifyEmail()) refuse
    // instead of reaching a user that is signed out.
    cognitoUser = null;

    this._runOnUserUpdateListeners(null);
    this._runOnLoginListeners(null);

    if (globalSignOutError) {
        throw globalSignOutError;
    }

    return toReturn;
}

export async function logout(params?: Form<{ global: boolean; }>): Promise<'SUCCESS: The user has been logged out.'> {
    await this.__connection;

    let { data } = extractFormData(params);

    if (this.__user?.anonymous) {
        // A temporary account ends with its session (owner decision 2026-10-23). Best effort:
        // whatever happens here the page is signed out below, and the backend sweeps the
        // account 30 minutes after its last keep-alive anyway. No global sign-out either: the
        // account is being deleted, and Cognito would refuse the call for a user that is gone.
        try {
            await request.bind(this)('anonymous-session', { end: true }, { auth: true });
        }
        catch (err) {
            this.log('logout:anonymous account not ended', err);
        }

        await _out.bind(this)();
        return 'SUCCESS: The user has been logged out.';
    }

    await _out.bind(this)(data?.global);
    return 'SUCCESS: The user has been logged out.';
}

export async function resendSignupConfirmation(): Promise<'SUCCESS: Signup confirmation e-mail has been sent.'> {
    if (!this.__request_signup_confirmation) {
        throw new SkapiError('Least one login attempt is required.', { code: 'INVALID_REQUEST' });
    }

    let resend = await request.bind(this)("confirm-signup", {
        username: this.__request_signup_confirmation,
    });

    return resend; // 'SUCCESS: Signup confirmation e-mail has been sent.'
}

export async function recoverAccount(
    /** Redirect url on confirmation success. */
    redirect: boolean | string = false
): Promise<"SUCCESS: Recovery e-mail has been sent."> {

    if (typeof redirect === 'string') {
        redirect = validator.Url(redirect);
    }

    else if (typeof redirect !== 'boolean') {
        throw new SkapiError('Argument should be type: <boolean | string>.', { code: 'INVALID_REQUEST' });
    }

    if (!this.__disabledAccount) {
        throw new SkapiError('Least one signin attempt of disabled account is required.', { code: 'INVALID_REQUEST' });
    }

    await request.bind(this)("recover-account", { username: this.__disabledAccount, redirect });
    return 'SUCCESS: Recovery e-mail has been sent.';
}

export async function login(
    form: Form<{
        /**
         * The account's permanent login username, when it was created with one.
         * Either this or the e-mail resolves the account.
         */
        username?: string;
        /**
         * The account's current login e-mail. 64 character max.
         * Required unless 'username' is given.
         */
        email: string;
        /** Password for signin. Should be at least 6 characters. */
        password: string;
    }>): Promise<UserProfile> {
        
    let params:any = validator.Params(form, {
        username: 'string',
        email: 'string',
        password: 'string'
    }, ['password']);

    await this.__authConnection;

    // The normalized (lowercased) form, kept aside rather than substituted. See
    // the fallback below for why it is not simply assigned over params.email.
    let normalizedEmail = null;

    if (params.email) {
        // incase user uses email instead of username
        try {
            normalizedEmail = validator.Email(params.email);
        } catch (err) {
            params.username = params.email;
            delete params.email;
        }
    }

    if (!params.username && !params.email) {
        throw new SkapiError('Least one of "username" or "email" is required.', { code: 'INVALID_PARAMETER' });
    }

    const typed = params.username || params.email;

    // The e-mail alias is always {service}-md5(LOWERCASED e-mail): that is the one
    // spelling Cognito knows an e-mail account by, so the lowercased e-mail is tried
    // FIRST. An e-mail typed with Caps Lock on, or capitalised by a phone keyboard,
    // then signs in on the first attempt. The raw string is kept as a fallback for
    // the one case it still resolves: an account whose USERNAME is an e-mail-shaped
    // mixed-case string (signup does not lowercase 'username').
    //
    // History: until 2.2.17 the order was the other way round, raw first and the
    // lowercased form on retry, and the retry keyed on Cognito's own error names
    // (UserNotFoundException, NotAuthorizedException). authenticateUser() renames
    // both to INCORRECT_USERNAME_OR_PASSWORD before they get here, so the retry
    // never ran and a capitalised e-mail was refused as a wrong password.
    const first = normalizedEmail || typed;
    const fallback = normalizedEmail && normalizedEmail !== typed ? typed : null;

    try {
        return await authentication.bind(this)().authenticateUser(first, params.password);
    }
    catch (err: any) {
        // Only retried for "no such user / bad credentials", under the name
        // authenticateUser() gives them (the raw Cognito names are kept in case a
        // path hands them through unmapped). A signup-confirmation or
        // disabled-account error means the account WAS found, so it stands.
        const retryable = err?.code === 'INCORRECT_USERNAME_OR_PASSWORD'
            || err?.code === 'UserNotFoundException'
            || err?.code === 'NotAuthorizedException';

        if (retryable && fallback) {
            try {
                return await authentication.bind(this)().authenticateUser(fallback, params.password);
            }
            catch (second: any) {
                // The fallback found an account (confirmation needed, disabled): its
                // error stands. It found none: the FIRST error stands, since the
                // lowercased address is the one an e-mail account is stored under,
                // and "incorrect password" must not turn into "no such account".
                const notFound = ['INCORRECT_USERNAME_OR_PASSWORD', 'NOT_EXISTS', 'UserNotFoundException', 'NotAuthorizedException'];
                throw notFound.includes(second?.code) ? err : second;
            }
        }

        throw err;
    }
    // INVALID_REQUEST: the account has been blacklisted.
    // NOT_EXISTS: the account does not exist.
}

export async function signup(
    form: Form<UserAttributes & {
        /** Required. Always. */
        email: string;
        password: String;
        /**
         * Optional. When given it becomes the account's PERMANENT login username,
         * which always logs the account in and can never be changed. The e-mail also
         * logs the account in, but only once it is verified: opening the signup
         * confirmation link verifies it, and without signup confirmation the user
         * verifies it with verifyEmail() after logging in with the username. After an
         * e-mail change the new e-mail logs in once it is verified the same way.
         * E-mail login is not enabled while that e-mail is already another account's
         * login ID; the username still works.
         * Leave it out and the e-mail alone is the login ID.
         */
        username?: string;
    }>,
    option?: {
        signup_confirmation?: boolean | string;
        /**
         * The newsletter the user is subscribed to once they confirm their e-mail, with no
         * newsletter confirmation e-mail of its own: `0` or `'public'` for the public
         * newsletter, `1` or `'authorized'` for Service Email, the name of a named newsletter
         * group of the service, or `true` for Service Email. Requires `signup_confirmation`;
         * a user whose e-mail is never confirmed is never subscribed. Defaults to false.
         */
        email_subscription?: boolean | number | string;
        login?: boolean;
        /**
         * Per-call e-mail template overrides.
         * Each value is the `message_id` of a template that the service owner
         * has previously uploaded via the Mail dashboard.
         */
        template?: {
            /** message_id of the template to use for the signup confirmation e-mail. */
            signup_confirmation?: string;
            /** message_id of the template to use for the welcome e-mail (sent on the user's first confirmed login). */
            welcome?: string;
        };
    }): Promise<UserProfile | "SUCCESS: The account has been created. User's signup confirmation is required." | 'SUCCESS: The account has been created.'> {

    await this.__authConnection;

    let paramRestrictions = {
        username: 'string',
        password: (v: string) => validator.Password(v),

        email: (v: string) => validator.Email(v),
        name: 'string',
        address: (v: any) => {
            if (!v) return '';

            if (typeof v === 'string') {
                return v;
            }

            if (typeof v === 'object') {
                return JSON.stringify(v);
            }

            return undefined;
        },
        gender: 'string',
        birthdate: (v: string) => v ? validator.Birthdate(v) : "",
        phone_number: (v: string) => v ? validator.PhoneNumber(v) : "",

        email_public: ['boolean', () => false],
        address_public: ['boolean', () => false],
        gender_public: ['boolean', () => false],
        birthdate_public: ['boolean', () => false],
        phone_number_public: ['boolean', () => false],
        access_group: 'number', // v=>{if(v > 0 && v < 100) return v else throw SkapiError(...)}
        misc: 'string',

        picture: (v: string) => { if (v) return validator.Url(v); else return "" },
        profile: (v: string) => { if (v) return validator.Url(v); else return "" },
        family_name: 'string',
        given_name: 'string',
        middle_name: 'string',
        nickname: 'string',
        website: (v: string) => { if (v) return validator.Url(v); else return "" },
    };

    let params = validator.Params(form || {}, paramRestrictions, ['email', 'password']);

    // always logout before creating an account (for users)
    await logout.bind(this)();

    option = validator.Params(option || {}, {
        email_subscription: (v: boolean | number | string) => {
            // false: nothing to subscribe to. true: Service Email, as it has always been.
            // 0 / 'public' and 1 / 'authorized' are the two numeric groups a signup can
            // choose; any other string is the name of a named group, in the grammar of
            // every other group taking method. The access groups 2 ~ 99 are refused.
            let value: boolean | number | string = v;
            if (typeof v === 'number' || (typeof v === 'string' && v !== 'public' && v !== 'authorized')) {
                const group = validator.newsletterGroup(v);
                if (typeof group === 'number' && group !== 0 && group !== 1) {
                    throw new SkapiError('"option.email_subscription" takes 0 (public), 1 (authorized), true, false or the name of a newsletter group.', { code: 'INVALID_PARAMETER' });
                }
                value = group;
            }
            else if (typeof v !== 'boolean' && typeof v !== 'string') {
                throw new SkapiError('"option.email_subscription" takes 0 (public), 1 (authorized), true, false or the name of a newsletter group.', { code: 'INVALID_PARAMETER' });
            }
            if (value !== false && !option?.signup_confirmation) {
                // the e-mail has to be confirmed before anyone is subscribed to anything
                throw new SkapiError('"option.signup_confirmation" is required for email subscription.', { code: 'INVALID_PARAMETER' });
            }
            return value;
        },
        signup_confirmation: (v: string | boolean) => {
            let value = v;
            if (typeof v === 'string') {
                value = validator.Url(v);
            }
            else if (typeof v === 'boolean') {
                value = v;
            }
            else {
                throw new SkapiError('"option.signup_confirmation" should be type: <string | boolean>.', { code: 'INVALID_PARAMETER' });
            }

            if (value && !params.email) {
                throw new SkapiError('"email" is required for signup confirmation.', { code: 'INVALID_PARAMETER' });
            }

            return value;
        },
        login: (v: boolean) => {
            if (typeof v === 'boolean') {
                if (option.signup_confirmation && v) {
                    throw new SkapiError('"login" is not allowed when "option.signup_confirmation" is true.', { code: 'INVALID_PARAMETER' });
                }
                return v;
            }
            throw new SkapiError('"option.login" should be type: boolean.', { code: 'INVALID_PARAMETER' });
        },
        template: (v: { signup_confirmation?: string; welcome?: string }) => {
            if (typeof v !== 'object' || v === null) {
                throw new SkapiError('"option.template" should be type: <object>.', { code: 'INVALID_PARAMETER' });
            }
            if (v.signup_confirmation !== undefined) {
                if (typeof v.signup_confirmation !== 'string' || !v.signup_confirmation) {
                    throw new SkapiError('"option.template.signup_confirmation" should be a non-empty <string> (template message_id).', { code: 'INVALID_PARAMETER' });
                }
                if (!option?.signup_confirmation) {
                    throw new SkapiError('"option.signup_confirmation" is required when "option.template.signup_confirmation" is set.', { code: 'INVALID_PARAMETER' });
                }
            }
            if (v.welcome !== undefined) {
                if (typeof v.welcome !== 'string' || !v.welcome) {
                    throw new SkapiError('"option.template.welcome" should be a non-empty <string> (template message_id).', { code: 'INVALID_PARAMETER' });
                }
            }
            return v;
        }
    });

    let logUser = option?.login || false;

    params.signup_confirmation = option?.signup_confirmation || false;;
    // 0 is a subscription (the public newsletter), so it must not fall through to false
    params.email_subscription = option?.email_subscription === undefined || option?.email_subscription === null ? false : option.email_subscription;

    if (params.email_public && !params.signup_confirmation) {
        throw new SkapiError('"option.signup_confirmation" should be true if "email_public" is set to true.', { code: 'INVALID_PARAMETER' });
    }

    // cognito signup process below

    params.service = this.service;
    params.owner = this.owner;

    // user creating account
    let newUser = authentication.bind(this)().createCognitoUser(params.username || params.email);

    for (let k of ['email_public',
        'address_public',
        'gender_public',
        'birthdate_public',
        'phone_number_public']) {
        params[k] = params[k] ? '1' : '0';
    }

    if (params.access_group) {
        params.access_group = params.access_group.toString();
    }

    let signup_key = (await request.bind(this)('signupkey', {
        username: newUser.cognitoUsername,
        signup_confirmation: typeof params.signup_confirmation === 'boolean' ? JSON.stringify(params.signup_confirmation) : params.signup_confirmation,
        email_subscription: params.email_subscription,
        template_confirmation: option?.template?.signup_confirmation || '',
        template_welcome: option?.template?.welcome || '',
    })).split(':');

    let signup_ticket = signup_key.slice(1).join(':');

    let attributeList = [
        new CognitoUserAttribute({
            Name: 'custom:signup',
            Value: signup_key[0]
        }),
        new CognitoUserAttribute({
            Name: 'locale',
            Value: signup_ticket.split('#')[1]
        }),
        new CognitoUserAttribute({
            Name: 'custom:signup_ticket',
            Value: signup_ticket
        })
    ];

    for (let k in paramRestrictions) {
        let customParams = [
            'email_public',
            'address_public',
            'gender_public',
            'birthdate_public',
            'phone_number_public',
            'misc',
            'service',
            'owner'
        ];
        if (params[k] === "") {
            continue;
        }

        if (k === 'username' || k === 'password' || k === 'access_group') {
            continue;
        }

        if (customParams.includes(k)) {
            attributeList.push(new CognitoUserAttribute({
                Name: 'custom:' + k,
                Value: params[k]
            }));
        }
        else {
            attributeList.push(new CognitoUserAttribute({
                Name: k,
                Value: params[k]
            }));
        }
    }

    // An account created with a username also signs in with its e-mail, through the
    // pool's preferred_username alias. That alias is NOT sent here: Cognito does not
    // accept preferred_username during registration when it is an alias attribute, and
    // an alias is legitimate only for a verified e-mail, so the backend adds it once the
    // e-mail is verified (the signup confirmation link, or verifyEmail()). Until then only
    // the username signs in, and the alias is never added when the e-mail already signs
    // in another account (the backend checks before writing it).

    await authentication.bind(this)().signup(newUser.cognitoUsername, params.password, attributeList);

    if (params.signup_confirmation) {
        cognitoUser = newUser.cognitoUser;
        this.__request_signup_confirmation = newUser.cognitoUsername;
        return "SUCCESS: The account has been created. User's signup confirmation is required.";
    }
    else if (logUser) {
        // log user in
        return login.bind(this)({ email: params.username || params.email, password: params.password });
    }

    return 'SUCCESS: The account has been created.';
}

export async function disableAccount(): Promise<'SUCCESS: account has been disabled.'> {
    await this.__connection;
    refuseAnonymous.bind(this)('be disabled');
    let result = await request.bind(this)('remove-account', { disable: this.__user.user_id }, { auth: true });
    await logout.bind(this)();
    return result;
}

export async function resetPassword(form: Form<{
    email: string;
    code: string | number;
    new_password: string;
}>): Promise<"SUCCESS: New password has been set."> {

    await this.__connection;

    let params = validator.Params(form, {
        email: (v: string) => validator.Email(v),
        code: ['number', 'string'],
        new_password: (v: string) => validator.Password(v)
    }, ['email', 'code', 'new_password']);

    let code = params.code, new_password = params.new_password;

    if (typeof code === 'number') {
        code = code.toString();
    }

    return new Promise(async (res, rej) => {
        let cognitoUser = authentication.bind(this)().createCognitoUser(params.email).cognitoUser;

        cognitoUser.confirmPassword(code, new_password, {
            onSuccess: result => {
                res("SUCCESS: New password has been set.");
            },
            onFailure: (err: any) => {
                rej(new SkapiError(err?.message || 'Failed to reset password.', { code: err?.code || 'ERROR', cause: err }));
            }
        });
    });
}

async function verifyAttribute(attribute: string, form: Form<{ code: string; }>, options?: { template?: { verification?: string } }): Promise<string> {
    await this.__connection;
    let code: string;

    if (!cognitoUser) {
        throw new SkapiError('The user has to be logged in.', { code: 'INVALID_REQUEST' });
    }

    refuseAnonymous.bind(this)('verify an e-mail');

    // E-mail only. Phone number verification was removed in 2.3.0: it sent a text message per
    // code, which does not scale and costs money; accounts protect themselves with MFA instead.
    if (attribute === 'email') {
        if (!this.__user.hasOwnProperty(attribute)) {
            throw new SkapiError('No e-mail to verify', { code: 'INVALID_REQUEST' });
        }

        if (this.__user?.[`${attribute}_verified`]) {
            return `SUCCESS: "${attribute}" is verified.`;
        }

        code = (form ? validator.Params(form, {
            code: 'string'
        }) : {}).code || '';
    }
    else {
        return;
    }

    // Optional per-call template override for the verification e-mail.
    let clientMetadata: { [k: string]: string } | undefined;
    const verificationMid = options?.template?.verification;
    if (verificationMid !== undefined) {
        if (typeof verificationMid !== 'string' || !verificationMid) {
            throw new SkapiError('"template.verification" should be a non-empty <string> (template message_id).', { code: 'INVALID_PARAMETER' });
        }
        clientMetadata = { template_verification: verificationMid };
    }

    // Cognito takes the access token as it is: refresh it first, as changePassword() does.
    await getJwtToken.bind(this)();

    return new Promise((res, rej) => {
        let callback: any = {
            onSuccess: (result: any) => {
                if (code) {
                    authentication.bind(this)().getSession({ refreshToken: true }).then(
                        () => {
                            if (this.__user) {
                                this.__user[attribute + '_verified'] = true;
                            }
                            res(`SUCCESS: "${attribute}" is verified.`);
                        }
                    ).catch(err => {
                        rej(err);
                    });
                }

                else {
                    res('SUCCESS: Verification code has been sent.');
                }
            },
            onFailure: (err: Record<string, any>) => {
                rej(
                    new SkapiError(
                        err.message || 'Failed to request verification code.',
                        {
                            code: err?.code
                        }
                    )
                );
            }
        };

        if (code) {
            cognitoUser?.verifyAttribute(attribute, code, callback);
        }
        else {
            callback.inputVerificationCode = null;
            cognitoUser?.getAttributeVerificationCode(attribute, callback, clientMetadata);
        }
    });
}

export function verifyEmail(form?: Form<{ code: string; }>, options?: { template?: { verification?: string } }): Promise<string> {
    // 'SUCCESS: Verification code has been sent.' | 'SUCCESS: "email" is verified.'
    return verifyAttribute.bind(this)('email', form, options);
}

export async function forgotPassword(
    form: Form<{
        /** Signin E-Mail. */
        email: string;
    }>,
    options?: {
        /**
         * Per-call e-mail template override. The password reset code always goes out by e-mail,
         * from the service's "forgot_password" template (its own kind, apart from the
         * "verification" template verifyEmail() uses). A message_id that does not exist falls
         * back to the template in use, or the built-in default.
         */
        template?: {
            /** message_id of the password reset template to use for this call. */
            forgot_password?: string;
        };
    }): Promise<"SUCCESS: Verification code has been sent."> {

    await this.__connection;

    let params = validator.Params(form, {
        email: (v: string) => validator.Email(v)
    }, ['email']);

    let clientMetadata: { [k: string]: string } | undefined;
    if (options?.template !== undefined) {
        if (typeof options.template !== 'object' || options.template === null || Array.isArray(options.template)) {
            throw new SkapiError('"template" should be type: <object>.', { code: 'INVALID_PARAMETER' });
        }
        // The password reset e-mail is its own template kind now; the old key names the e-mail
        // verification template, which this call never sends.
        if ((options.template as any).verification !== undefined) {
            throw new SkapiError('"template.verification" is not an option of forgotPassword(). Use "template.forgot_password" (template message_id).', { code: 'INVALID_PARAMETER' });
        }
        const forgotPasswordMid = options.template.forgot_password;
        if (forgotPasswordMid !== undefined) {
            if (typeof forgotPasswordMid !== 'string' || !forgotPasswordMid) {
                throw new SkapiError('"template.forgot_password" should be a non-empty <string> (template message_id).', { code: 'INVALID_PARAMETER' });
            }
            clientMetadata = { template_forgot_password: forgotPasswordMid };
        }
    }

    return new Promise(async (res, rej) => {
        let cognitoUser = authentication.bind(this)().createCognitoUser(params.email).cognitoUser;
        cognitoUser.forgotPassword({
            onSuccess: result => {
                res("SUCCESS: Verification code has been sent.");
            },
            onFailure: (err: any) => {
                // create SkapiError from err
                /*
                UserNotFoundException	User does not exist in the user pool
                InvalidParameterException	Invalid parameter (e.g., missing required attribute)
                NotAuthorizedException	User is not authorized (e.g., user is disabled)
                LimitExceededException	Attempt limit exceeded, try again later
                TooManyRequestsException	Too many requests made to the API
                CodeDeliveryFailureException	Failed to deliver the verification code (email/SMS issue)
                UnexpectedLambdaException	Unexpected exception with Lambda trigger
                UserLambdaValidationException	User validation exception from Lambda trigger
                InvalidLambdaResponseException	Invalid response from Lambda trigger
                InvalidSmsRoleAccessPolicyException	Invalid SMS role access policy
                InvalidSmsRoleTrustRelationshipException	Invalid SMS role trust relationship
                InvalidEmailRoleAccessPolicyException	Invalid email role access policy
                ResourceNotFoundException	Resource not found (user pool doesn't exist)
                InternalErrorException	Internal server error
                ForbiddenException	WAF blocked the request
                */

                let { parsed, code } = cognitoErrorParser(err);

                let mappedCode = {
                    UserNotFoundException: 'NOT_EXISTS',
                    InvalidParameterException: 'INVALID_PARAMETER',
                    NotAuthorizedException: 'INVALID_REQUEST',
                    LimitExceededException: 'REQUEST_EXCEED',
                    TooManyRequestsException: 'REQUEST_EXCEED',
                    CodeDeliveryFailureException: 'CODE_DELIVERY_FAILURE'
                }[code] || parsed.code || code || 'ERROR';

                rej(new SkapiError(parsed.message, { code: mappedCode, cause: err }));
            }
        }, clientMetadata);
    });
}

/**
 * Checks with Cognito that `password` is the signed-in account's current password, by an SRP
 * sign-in (InitiateAuth USER_SRP_AUTH, then PASSWORD_VERIFIER) for the account's own username.
 * Used by unlockEncryptionWithRecoveryCode() before it re-wraps the keyring under that password.
 *
 * The sign-in runs on a throwaway Cognito user with its own in-memory storage: the current
 * session, its stored tokens and the login and user-update listeners are not touched, and any
 * tokens Cognito answers with are dropped. Tokens, or any next step Cognito asks for after the
 * password step (an MFA code, MFA setup, a new password), mean the password is right.
 *
 * Resolves false without asking Cognito when the session was signed in with openIdLogin(): the
 * backend gave that password to the SDK and the app never saw it, so the app has no password of
 * that account to give here and the call works as it did before this check.
 */
// The Cognito username of the current sign-in only: the session's id token, or the token
// loginWithToken() stored when it was given no session. cognitoUser can still hold an earlier
// sign-in's user.
function currentCognitoUsername(this: any): string {
    let username = this.session?.getIdToken?.()?.payload?.['cognito:username'];
    if (!username && this.bearerToken) {
        try {
            username = getUserFromToken(this.bearerToken)?.['cognito:username'];
        } catch (e) { }
    }
    return username || '';
}

/**
 * The account password the current openIdLogin() sign-in was made with (record encryption on, the
 * older password path), or '' for any other sign-in (a password sign-in, the proof path, a restored
 * session, encryption off). The app never sees it; the encryption keyring adds a wrap under it when
 * the keyring is opened another way in this session.
 */
export function openIdSignInPassword(this: any): string {
    let held = openIdSignInUser.get(this);
    if (!held?.password || !this.user?.user_id || held.username !== currentCognitoUsername.call(this)) {
        return '';
    }
    return held.password;
}

export function verifyCurrentPassword(password: string): Promise<boolean> {
    let username = currentCognitoUsername.call(this);
    if (!this.user?.user_id || !username) {
        return Promise.reject(new SkapiError('User login is required.', { code: 'INVALID_REQUEST' }));
    }
    if (openIdSignInUser.get(this)?.username === username) {
        return Promise.resolve(false);
    }

    let data: Record<string, any> = {};
    let throwaway = new CognitoUser({
        Username: username,
        Pool: this.userPool,
        Storage: {
            getItem: (k: string) => data[k],
            setItem: (k: string, v: any) => { data[k] = v; },
            removeItem: (k: string) => { delete data[k]; }
        }
    });

    return new Promise((res, rej) => {
        let correct = () => {
            data = {};
            throwaway.signInUserSession = null;
            throwaway.Session = null;
            res(true);
        };
        throwaway.authenticateUser(new AuthenticationDetails({ Username: username, Password: password }), {
            onSuccess: correct,
            totpRequired: correct,
            mfaRequired: correct,
            selectMFAType: correct,
            mfaSetup: correct,
            newPasswordRequired: correct,
            // Not a step that follows a correct password: refused as the other SDKs refuse it.
            customChallenge: () => {
                data = {};
                throwaway.Session = null;
                rej(new SkapiError('The password could not be checked: unexpected sign-in step CUSTOM_CHALLENGE.', { code: 'UnexpectedChallenge' }));
            },
            onFailure: (err: any) => {
                let { parsed, code } = cognitoErrorParser(err);
                let cognitoMessage = typeof err?.message === 'string' ? err.message : '';
                if (code === 'NotAuthorizedException' && !cognitoMessage.includes('User is disabled.')) {
                    rej(new SkapiError("The password is not this account's current password.", { code: 'INCORRECT_USERNAME_OR_PASSWORD', cause: err }));
                }
                else if (code === 'TooManyRequestsException' || code === 'LimitExceededException') {
                    rej(new SkapiError('Too many attempts. Please try again later.', { code: 'REQUEST_EXCEED', cause: err }));
                }
                else {
                    rej(parsed);
                }
            }
        });
    });
}

export async function changePassword(params: {
    new_password: string;
    current_password: string;
}): Promise<'SUCCESS: Password has been changed.'> {
    await this.__connection;
    if (!this.session) {
        throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
    }

    refuseAnonymous.bind(this)('change their password');

    let p = validator.Params(params, {
        'current_password': 'string',
        'new_password': 'string'
    });

    if (!p?.current_password) {
        throw new SkapiError('"current_password" is required to change password.', { code: 'INVALID_PARAMETER' });
    }

    if (!p?.new_password) {
        throw new SkapiError('"new_password" is required to change password.', { code: 'INVALID_PARAMETER' });
    }

    validator.Password(p.current_password);
    validator.Password(p.new_password);

    // Cognito takes the access token as it is: refresh it first when it is close to expiry, or a
    // session left idle past it fails with "User is not authenticated" (as mfaAccountUser() does).
    await getJwtToken.bind(this)();

    // Re-wrap the encryption master key for the new password BEFORE Cognito
    // changes it. Order is load-bearing: the keyring must never be left holding
    // only a wrap under a password that no longer exists. Both wraps are valid
    // in between, and unlock tries each in turn, so a crash here is survivable.
    let staleWraps: string[] = [];
    if (encState.call(this)) {
        staleWraps = await rewrapForPasswordChange.bind(this)(p.current_password, p.new_password);
    }

    return new Promise((res, rej) => {
        cognitoUser.changePassword(
            p.current_password,
            p.new_password,
            (err: any, result: any) => {
                if (err) {
                    if (err?.code === "InvalidParameterException") {
                        rej(new SkapiError('Invalid password parameter.', { code: 'INVALID_PARAMETER' }));
                    }
                    else if (err?.code === "NotAuthorizedException") {
                        rej(new SkapiError('Incorrect password.', { code: 'INVALID_REQUEST' }));
                    }
                    else if (err?.code === "TooManyRequestsException" || err?.code === "LimitExceededException") {
                        rej(new SkapiError('Too many attempts. Please try again later.', { code: 'REQUEST_EXCEED' }));
                    }
                    else {
                        let { parsed, code } = cognitoErrorParser(err);
                        rej(parsed);
                    }
                    return;
                }

                // Now that the old password is gone, drop its wrap. Best
                // effort: a failure leaves a stale wrap that can still be
                // opened only by someone who already knows the old password.
                if (encState.call(this)) {
                    pruneKeyringWraps.bind(this)(staleWraps).catch(e => this.log('encryption:prune:failed', e));
                }

                res('SUCCESS: Password has been changed.');
            });
    });
}

// ---- Authenticator app (TOTP) MFA ------------------------------------------------------------
//
// Optional, per account: a user turns it on with setupMFA() + enableMFA(), after which login()
// rejects with MFA_REQUIRED and verifyMFA() finishes the sign-in. SMS MFA is never used.
// A project admin can turn it off for a user who lost their device (disableUserMFA in admin.ts).

function mfaCode(form: Form<{ code: string; }>, fieldName = 'code'): string {
    let params = validator.Params(form, { [fieldName]: 'string' }, [fieldName]);
    let code = String(params[fieldName]).replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) {
        throw new SkapiError(`"${fieldName}" should be the 6 digit code from the authenticator app.`, { code: 'INVALID_PARAMETER' });
    }
    return code;
}

function mfaCodeError(err: any, wrongCodeName: string): SkapiError {
    let { parsed, code } = cognitoErrorParser(err);
    if (code === wrongCodeName || code === 'CodeMismatchException') {
        return new SkapiError('Incorrect authenticator code.', { code: 'INVALID_CODE', cause: err });
    }
    if (code === 'ExpiredCodeException') {
        return new SkapiError('This authenticator code was already used. Wait for the next code.', { code: 'INVALID_CODE', cause: err });
    }
    if (code === 'TooManyRequestsException' || code === 'LimitExceededException' || code === 'TooManyFailedAttemptsException') {
        return new SkapiError('Too many attempts. Please try again later.', { code: 'REQUEST_EXCEED', cause: err });
    }
    return parsed;
}

/** The signed-in Cognito user with a fresh session, for the account's own MFA settings. */
async function mfaAccountUser(what: string): Promise<CognitoUser> {
    await this.__connection;
    if (!this.session || !cognitoUser) {
        throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
    }
    refuseAnonymous.bind(this)(what);
    await getJwtToken.bind(this)(); // refreshes the tokens when they are close to expiry
    if (!cognitoUser) {
        throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
    }
    return cognitoUser;
}

export async function verifyMFA(form: Form<{ code: string; }>): Promise<UserProfile> {
    let code = mfaCode(form);
    await this.__authConnection;

    let pending = this.__pending_mfa;
    if (!pending) {
        throw new SkapiError('No sign-in is waiting for an authenticator code. Call login() first.', { code: 'INVALID_REQUEST' });
    }

    return new Promise((res, rej) => {
        pending.cognitoUser.sendMFACode(code, {
            onSuccess: () => {
                if (this.__pending_mfa === pending) {
                    this.__pending_mfa = null;
                }
                pending.finish().then(res).catch(rej);
            },
            onFailure: (err: any) => {
                let error = mfaCodeError(err, 'CodeMismatchException');
                if (error.code !== 'INVALID_CODE') {
                    // An expired or refused sign-in cannot take another code: it starts over with login().
                    if (this.__pending_mfa === pending) {
                        this.__pending_mfa = null;
                    }
                    if (cognitoErrorParser(err).code === 'NotAuthorizedException') {
                        rej(new SkapiError('The sign-in has expired. Call login() again.', { code: 'INVALID_REQUEST', cause: err }));
                        return;
                    }
                }
                rej(error);
            }
        }, 'SOFTWARE_TOKEN_MFA');
    });
}

export async function setupMFA(options?: {
    issuer?: string;
    account_name?: string;
}): Promise<{ secret: string; uri: string; }> {
    let opt = validator.Params(options || {}, {
        issuer: 'string',
        account_name: 'string'
    });

    let user = await mfaAccountUser.bind(this)('set up MFA');

    let secret: string = await new Promise((res, rej) => {
        user.associateSoftwareToken({
            associateSecretCode: (secretCode: string) => res(secretCode),
            onFailure: (err: any) => rej(mfaCodeError(err, ''))
        });
    });

    let issuer = (opt?.issuer || this.connection?.service_name || this.service || '').replace(/:/g, ' ').trim();
    let accountName = (opt?.account_name || this.user?.email || this.user?.username || this.user?.user_id || '').replace(/:/g, ' ').trim();
    let label = issuer ? `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}` : encodeURIComponent(accountName);
    let uri = `otpauth://totp/${label}?secret=${secret}${issuer ? `&issuer=${encodeURIComponent(issuer)}` : ''}&algorithm=SHA1&digits=6&period=30`;

    return { secret, uri };
}

/**
 * Turns the account's authenticator app MFA on after setupMFA(), confirming a code from the app.
 *
 * With `password`, every other session of the account is signed out and this one stays signed in:
 * the password is checked first (a throwaway SRP sign-in, verifyCurrentPassword), then the code;
 * then Cognito signs every session out (GlobalSignOut, this one's refresh token too), this session
 * signs in again with the password while MFA is still off (so no code is asked for), and only then
 * MFA is switched on. Without `password` other sessions stay signed in, as before.
 *
 * A session signed in with openIdLogin() has no password the app knows: it turns MFA on without
 * `password`. An account that already has MFA on keeps its sessions as they are.
 */
export async function enableMFA(form: Form<{ code: string; password?: string; }>): Promise<'SUCCESS: MFA has been enabled.'> {
    let params = validator.Params(form, {
        code: 'string',
        password: 'string'
    }, ['code']);
    let code = mfaCode({ code: params.code });
    let password = typeof params?.password === 'string' ? params.password : '';
    let user = await mfaAccountUser.bind(this)('turn on MFA');
    let username = currentCognitoUsername.call(this);

    // Signing the other sessions out takes a sign-in again without a code, so only while MFA is off.
    let signOutOthers = !!password && !(await getMFAStatus.bind(this)()).enabled;

    if (password) {
        let checked = await verifyCurrentPassword.bind(this)(password);
        if (!checked) {
            throw new SkapiError('This session was signed in with an OpenID provider and has no password to check. Turn on MFA without "password".', { code: 'INVALID_REQUEST' });
        }
    }

    await new Promise((res, rej) => {
        user.verifySoftwareToken(code, undefined, {
            onSuccess: (data: any) => res(data),
            onFailure: (err: any) => {
                let { code: cognitoCode } = cognitoErrorParser(err);
                if (cognitoCode === 'SoftwareTokenMFANotFoundException' || (cognitoCode === 'InvalidParameterException' && /software token/i.test(err?.message || ''))) {
                    rej(new SkapiError('Call setupMFA() first.', { code: 'INVALID_REQUEST', cause: err }));
                    return;
                }
                rej(mfaCodeError(err, 'EnableSoftwareTokenMFAException'));
            }
        });
    });

    if (signOutOthers) {
        // Every refresh token of the account is revoked, this session's too.
        await new Promise((res, rej) => {
            user.globalSignOut({
                onSuccess: (result: any) => res(result),
                onFailure: (err: any) => rej(cognitoErrorParser(err).parsed)
            });
        });
        // This session signs in again before MFA is on, so no code is asked for. The app's onLogin
        // listener hears the same user again.
        try {
            await authentication.bind(this)().authenticateUser(username, password, true);
        }
        catch (err: any) {
            await _out.bind(this)();
            throw new SkapiError('Every session was signed out, but this one could not sign in again. MFA is still off: sign in and turn it on again.', { code: 'INVALID_REQUEST', cause: err });
        }
        user = await mfaAccountUser.bind(this)('turn on MFA');
    }

    await new Promise((res, rej) => {
        user.setUserMfaPreference(undefined, { Enabled: true, PreferredMfa: true }, (err: any) => {
            if (err) {
                rej(cognitoErrorParser(err).parsed);
                return;
            }
            res(null);
        });
    });

    return 'SUCCESS: MFA has been enabled.';
}

/**
 * Turns the account's authenticator app MFA off. Proof is required: a current code from the
 * authenticator app, or the account's password. A signed-in session alone is not enough, so an
 * unattended device cannot switch the second step off.
 *
 * - code: checked by Cognito against the app the account set up (VerifySoftwareToken). The
 *   account's MFA settings stay as they are when the code is wrong.
 * - password: checked by a throwaway SRP sign-in (verifyCurrentPassword); the current session is
 *   not touched. A session signed in with openIdLogin() has no password the app knows, so it gives
 *   a code instead.
 *
 * When both are given the code is used. An account that has MFA off already answers SUCCESS with
 * no check, as before.
 */
export async function disableMFA(form: Form<{ code?: string; password?: string; }>): Promise<'SUCCESS: MFA has been disabled.'> {
    let params = validator.Params(form || {}, {
        code: 'string',
        password: 'string'
    });
    let hasCode = typeof params?.code === 'string' && params.code !== '';
    let hasPassword = typeof params?.password === 'string' && params.password !== '';
    if (!hasCode && !hasPassword) {
        throw new SkapiError('A current code from the authenticator app ("code") or the account password ("password") is required to turn off MFA.', { code: 'INVALID_PARAMETER' });
    }
    let code = hasCode ? mfaCode({ code: params.code }) : '';

    let user = await mfaAccountUser.bind(this)('turn off MFA');

    if (!(await getMFAStatus.bind(this)()).enabled) {
        return 'SUCCESS: MFA has been disabled.';
    }

    if (hasCode) {
        await new Promise((res, rej) => {
            (user as any).client.request('VerifySoftwareToken', {
                AccessToken: user.getSignInUserSession().getAccessToken().getJwtToken(),
                UserCode: code
            }, (err: any, result: any) => {
                if (err) {
                    rej(mfaCodeError(err, 'EnableSoftwareTokenMFAException'));
                    return;
                }
                if (result?.Status !== 'SUCCESS') {
                    rej(new SkapiError('Incorrect authenticator code.', { code: 'INVALID_CODE' }));
                    return;
                }
                res(null);
            });
        });
    }
    else {
        let checked = await verifyCurrentPassword.bind(this)(params.password);
        if (!checked) {
            throw new SkapiError('This session was signed in with an OpenID provider and has no password to check. Give a current code from the authenticator app instead.', { code: 'INVALID_REQUEST' });
        }
    }

    await new Promise((res, rej) => {
        user.setUserMfaPreference(undefined, { Enabled: false, PreferredMfa: false }, (err: any) => {
            if (err) {
                rej(cognitoErrorParser(err).parsed);
                return;
            }
            res(null);
        });
    });

    return 'SUCCESS: MFA has been disabled.';
}

export async function getMFAStatus(): Promise<{ enabled: boolean; }> {
    let user = await mfaAccountUser.bind(this)('use MFA');

    // GetUser straight from the client: the library's getUserData() caches the answer in storage,
    // and a cached "enabled: false" would hide a change made on another device.
    let data: any = await new Promise((res, rej) => {
        (user as any).client.request('GetUser', {
            AccessToken: user.getSignInUserSession().getAccessToken().getJwtToken()
        }, (err: any, result: any) => {
            if (err) {
                rej(cognitoErrorParser(err).parsed);
                return;
            }
            res(result);
        });
    });

    let list: string[] = Array.isArray(data?.UserMFASettingList) ? data.UserMFASettingList : [];
    return { enabled: list.includes('SOFTWARE_TOKEN_MFA') };
}

export async function updateProfile(form: Form<UserAttributes>): Promise<UserProfile> {
    await this.__connection;
    if (!this.session) {
        throw new SkapiError('User login is required.', { code: 'INVALID_REQUEST' });
    }

    refuseAnonymous.bind(this)('edit their profile');

    let params = validator.Params(form || {}, {
        user_id: (v: string) => validator.UserId(v),
        email: (v: string) => validator.Email(v),
        address: (v: any) => {
            if (!v) return '';

            if (typeof v === 'string') {
                return v;
            }

            if (typeof v === 'object') {
                return JSON.stringify(v);
            }

            return undefined;
        },
        name: 'string',
        gender: 'string',
        birthdate: (v: string) => v ? validator.Birthdate(v) : "",
        phone_number: (v: string) => v ? validator.PhoneNumber(v) : "",
        email_public: 'boolean',
        phone_number_public: 'boolean',
        address_public: 'boolean',
        gender_public: 'boolean',
        birthdate_public: 'boolean',
        misc: 'string',

        picture: (v: string) => v ? validator.Url(v) : "",
        profile: (v: string) => v ? validator.Url(v) : "",
        family_name: 'string',
        given_name: 'string',
        middle_name: 'string',
        nickname: 'string',
        website: (v: string) => v ? validator.Url(v) : "",
    });

    if (params && typeof params === 'object' && !Object.keys(params).length) {
        return this.user;
    }

    // No preferred_username is sent with a new e-mail. It is the pool's e-mail login alias,
    // and writing it here pointed login at an address the user had not verified, in the same
    // call as the e-mail and before any code was confirmed, so anyone could take the login
    // handle of an e-mail they do not own. Cognito writes the new e-mail unverified; the
    // backend gives the account that e-mail's login once verifyEmail() confirms it (the
    // session refresh that follows runs the server claim), and removes an alias the account's
    // own verified e-mail does not prove. A username, or the e-mail an account without one
    // was created with, always logs in.

    let collision = [
        ['email_public', 'email_verified', "User's e-mail should be verified to set"]
        // phone_number_public needs no verification since 2.3.0, like address_public: phone
        // numbers are no longer verified.
    ];

    if (this.__user) {
        for (let c of collision) {
            if (params[c[0]] && !this.__user[c[1]]) {
                throw new SkapiError(`${c[2]} "${c[0]}" to true.`, { code: 'INVALID_REQUEST' });
            }
        }
    }

    // delete unchanged values, convert key names to cognito attributes
    let toRemove = [];
    for (let k in params) {
        if (params[k] === this.user[k]) {
            toRemove.push(k);
            continue;
        }

        let customAttr = [
            'email_public',
            'phone_number_public',
            'address_public',
            'gender_public',
            'birthdate_public',
            'misc'
        ];

        if (customAttr.includes(k)) {
            let parseValue = params[k];

            if (typeof parseValue === 'boolean') {
                parseValue = parseValue ? '1' : '0';
            }

            params['custom:' + k] = parseValue;
            toRemove.push(k);
        }
    }

    for (let k of toRemove) {
        delete params[k];
    }

    if (params.user_id) {
        let user_id = params.user_id;
        if (user_id === this.user.user_id) {
            delete params.user_id;
        }
        else {
            return request.bind(this)('admin-edit-profile', { attributes: params }, { auth: true });
        }
    }

    if (params && typeof params === 'object' && Object.keys(params).length) {
        // format params to cognito attribute
        let toSet: Array<CognitoUserAttribute> = [];
        for (let key in params) {
            toSet.push(new CognitoUserAttribute({
                Name: key,
                Value: params[key]
            }));
        }

        // Cognito takes the access token as it is: refresh it first, as changePassword() does.
        await getJwtToken.bind(this)();

        await new Promise((res, rej) => {
            cognitoUser?.updateAttributes(
                toSet,
                (err: any, result: any) => {
                    if (err) {
                        rej(
                            [
                                err?.code || err?.name,
                                err?.message || `Failed to update user settings.`
                            ]
                        );
                    }
                    res(result);
                });
        });

        await authentication.bind(this)().getSession({ refreshToken: true });
        return this.user;
    }

    return this.user;
}

export async function getUsers(
    params?: {
        searchFor: string;
        value: string | number | boolean | string[];
        condition?: '>' | '>=' | '=' | '<' | '<=' | 'gt' | 'gte' | 'eq' | 'lt' | 'lte';
        range?: string | number | boolean;
    },
    fetchOptions?: FetchOptions): Promise<DatabaseResponse<UserPublic>> {

    params = extractFormData(params).data as any;

    if (!params) {
        // set default value
        params = {
            searchFor: 'timestamp',
            condition: '>',
            value: 0
        };

        if (!fetchOptions) {
            fetchOptions = {};
        }

        fetchOptions.ascending = false;
    }

    await this.__connection;

    const searchForTypes = {
        'user_id': (v: string) => validator.UserId(v),
        'email': 'string',
        'phone_number': 'string',
        'locale': (v: string) => {
            if (typeof v !== 'string' || typeof v === 'string' && v.length > 5) {
                throw new SkapiError('Value of "locale" should be a country code.', { code: 'INVALID_PARAMETER' });
            }
            return v;
        },
        'name': 'string',
        'address': 'string',
        'gender': 'string',
        'birthdate': (v: string) => validator.Birthdate(v),
        'subscribers': 'number',
        'timestamp': 'number',
        'access_group': 'number',
        'approved': 'string'
    };

    let required = ['searchFor', 'value'];

    let checkSingleValue = (v: any, label: 'Value' | 'Range') => {
        let checker = searchForTypes[params.searchFor];
        if (typeof checker === 'function') {
            return checker(v);
        }

        else if (typeof v !== checker) {
            throw new SkapiError(`${label} does not match the type of "${params.searchFor}" index.`, { code: 'INVALID_PARAMETER' });
        }

        return v;
    };

    params = validator.Params(params, {
        searchFor: [
            'user_id',
            'name',
            'email',
            'phone_number',
            'address',
            'gender',
            'birthdate',
            'locale',
            'subscribers',
            'timestamp',
            'access_group',
            'approved'
        ],
        condition: ['>', '>=', '=', '<', '<=', 'gt', 'gte', 'eq', 'lt', 'lte', () => '='],
        // "value" may be a list of several exact values to fetch at once (not a range).
        value: (v: any) => Array.isArray(v) ? v.map(single => checkSingleValue(single, 'Value')) : checkSingleValue(v, 'Value'),
        range: (v: any) => checkSingleValue(v, 'Range')
    }, required);

    if (params?.condition && params?.condition !== '=' && params.hasOwnProperty('range')) {
        throw new SkapiError('Conditions does not apply on range search.', { code: 'INVALID_PARAMETER' });
    }

    if (Array.isArray(params.value) && (params.condition !== '=' || params.range)) {
        throw new SkapiError(`Conditions are not allowed on a list of "${params.searchFor}" values. Search for a single value to use a condition or range.`, { code: 'INVALID_PARAMETER' });
    }

    if (typeof params?.value === 'string' && !params?.value) {
        throw new SkapiError('Value should not be an empty string.', { code: 'INVALID_PARAMETER' });
    }

    if (typeof params?.searchFor === 'string' && !params?.searchFor) {
        throw new SkapiError('"searchFor" should not be an empty string.', { code: 'INVALID_PARAMETER' });
    }

    return request.bind(this)('get-users', params, { auth: true, fetchOptions });
}

/**
 * Not official. Bleeding edge.<br>
 * Retrieves, reverts e-mail to last verified email.<br>
 * @returns Last verified e-mail address, or updated userProfile when params.revert is true.
 */
export async function lastVerifiedEmail(params?: {
    /** Reverts to last verified e-mail when true. */
    revert: boolean;
}): Promise<string | UserProfile> {
    await this.__connection;
    refuseAnonymous.bind(this)('change their e-mail');
    let res = await request.bind(this)('last-verified-email', params, { auth: true });
    if (res.includes('SUCCESS')) {
        await authentication.bind(this)().getSession({ refreshToken: true });
        return this.user;
    }
    return res;
}
