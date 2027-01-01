// Client for the TV's local SmartCast API.
import https from 'node:https';

export class TvError extends Error {
  /** @param {'UNREACHABLE'|'AUTH'|'REJECTED'} code */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const AUTH_RESULTS = new Set(['REQUIRES_PAIRING', 'PAIRING_DENIED', 'CHALLENGE_INCORRECT']);

export class SmartCast {
  constructor({ host, port = 7345, authToken = null, timeoutMs = 2500 }) {
    Object.assign(this, { host, port, authToken, timeoutMs });
    // The TV serves a self-signed certificate, so it can't be verified. This agent is only ever
    // used for the configured TV.
    this.agent = new https.Agent({ keepAlive: true, maxSockets: 2, rejectUnauthorized: false });
  }

  close() {
    this.agent.destroy();
  }

  request(method, path, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const headers = { Accept: 'application/json' };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (this.authToken) headers.AUTH = this.authToken;

      const unreachable = (detail) => reject(new TvError(`TV not reachable: ${detail}`, 'UNREACHABLE'));
      const req = https.request(
        { host: this.host, port: this.port, method, path, headers, agent: this.agent },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('error', (error) => unreachable(error.message));
          res.on('end', () => {
            clearTimeout(timer);
            try {
              resolve(parse(path, res.statusCode, Buffer.concat(chunks).toString('utf8')));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      // A total deadline: a socket timeout alone would let a trickling response hang the poll loop.
      const timer = setTimeout(() => req.destroy(new Error(`no answer in ${this.timeoutMs} ms`)), this.timeoutMs);
      req.on('error', (error) => {
        clearTimeout(timer);
        unreachable(error.message);
      });
      req.end(payload);
    });
  }

  /** Read-only and works without pairing. */
  async deviceInfo() {
    return (await this.request('GET', '/state/device/deviceinfo')).ITEMS?.[0]?.VALUE ?? {};
  }

  async isOn() {
    return (await this.request('GET', '/state/device/power_mode')).ITEMS?.[0]?.VALUE === 1;
  }

  /** @returns {Promise<{nameSpace:number, appId:string, message:string|null}|null>} */
  async currentApp() {
    const value = (await this.request('GET', '/app/current')).ITEM?.VALUE;
    if (!value || value.APP_ID === undefined || value.NAME_SPACE === undefined) return null;
    return { nameSpace: Number(value.NAME_SPACE), appId: String(value.APP_ID), message: value.MESSAGE ?? null };
  }

  async launch({ nameSpace, appId, message = null }) {
    await this.request('PUT', '/app/launch', {
      VALUE: { NAME_SPACE: nameSpace, APP_ID: appId, MESSAGE: message },
    });
  }

  /** Opens a web page in the TV's built-in web launcher. */
  launchPage(url) {
    return this.launch({ nameSpace: 4, appId: '17', message: url });
  }

  /** Presses one button of the remote. */
  press(key) {
    const [CODESET, CODE] = { down: [3, 0], left: [3, 1], ok: [3, 2], right: [3, 7], up: [3, 8] }[key];
    return this.request('PUT', '/key_command/', { KEYLIST: [{ CODESET, CODE, ACTION: 'KEYPRESS' }] });
  }

  launchVizioHome() {
    return this.launch({ nameSpace: 4, appId: '1', message: '{"app":"home","bundle":"bundles/home"}' });
  }

  /** Shows a PIN on the TV. */
  async startPairing(deviceId, deviceName) {
    const { ITEM } = await this.request('PUT', '/pairing/start', { DEVICE_ID: deviceId, DEVICE_NAME: deviceName });
    return { deviceId, token: ITEM?.PAIRING_REQ_TOKEN, challengeType: ITEM?.CHALLENGE_TYPE ?? 1 };
  }

  /** @returns {Promise<string>} the auth token */
  async finishPairing({ deviceId, token, challengeType }, pin) {
    const { ITEM } = await this.request('PUT', '/pairing/pair', {
      DEVICE_ID: deviceId,
      CHALLENGE_TYPE: challengeType,
      RESPONSE_VALUE: pin,
      PAIRING_REQ_TOKEN: token,
    });
    if (!ITEM?.AUTH_TOKEN) throw new TvError('The TV did not return a pairing token', 'REJECTED');
    return ITEM.AUTH_TOKEN;
  }
}

function parse(path, httpStatus, text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  // The TV usually reports errors in STATUS.RESULT rather than in the HTTP status.
  const result = String(json?.STATUS?.RESULT ?? '').toUpperCase();
  if (result === 'SUCCESS') return json;
  if (httpStatus === 401 || httpStatus === 403 || AUTH_RESULTS.has(result)) {
    throw new TvError(`The TV refused ${path}: pairing needed or PIN incorrect`, 'AUTH');
  }
  throw new TvError(`The TV rejected ${path}: ${result || `HTTP ${httpStatus}`}`, 'REJECTED');
}
