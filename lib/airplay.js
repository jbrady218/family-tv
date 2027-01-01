// Asks the TV whether someone is using AirPlay, so our home screen doesn't jump in front of it.
// AirPlay receivers answer GET /info with a small Apple property list that includes "statusFlags".

const RECEIVING = 1 << 17, RELAY = 1 << 11; // some makers set the second one instead

/** Reads one whole number from the outer dictionary of a binary property list. */
export function numberIn(buf, key) {
  if (buf.length < 40 || buf.toString('latin1', 0, 6) !== 'bplist') {
    const m = new RegExp(`<key>${key}</key>\\s*<integer>(\\d+)</integer>`).exec(buf.toString('utf8'));
    return m ? Number(m[1]) : null;
  }
  const t = buf.length - 32, offSize = buf[t + 6], refSize = buf[t + 7];
  const count = Number(buf.readBigUInt64BE(t + 8)), top = Number(buf.readBigUInt64BE(t + 16)), table = Number(buf.readBigUInt64BE(t + 24));
  const at = (i) => { if (!(i < count)) throw new Error('bad list'); return buf.readUIntBE(table + i * offSize, offSize); };
  const size = (p) => { const n = buf[p] & 15; if (n < 15) return [n, p + 1]; const w = 1 << (buf[p + 1] & 15); return [buf.readUIntBE(p + 2, w), p + 2 + w]; };
  const dict = at(top); if (buf[dict] >> 4 !== 13) return null;
  const [n, refs] = size(dict);
  for (let i = 0; i < n; i++) {
    const k = at(buf.readUIntBE(refs + i * refSize, refSize)); if (buf[k] >> 4 !== 5) continue;
    const [len, s] = size(k); if (buf.toString('latin1', s, s + len) !== key) continue;
    const v = at(buf.readUIntBE(refs + (n + i) * refSize, refSize)); if (buf[v] >> 4 !== 1) return null;
    const w = 1 << (buf[v] & 15); return w > 6 ? Number(buf.readBigUInt64BE(v + 1 + w - 8)) : buf.readUIntBE(v + 1, w);
  }
  return null;
}

export class AirPlay {
  constructor({ tv, host, port = 7000 }) { Object.assign(this, { tv, host, port, idle: null, last: 'not checked' }); }

  async flags() {
    try {
      const r = await fetch(`http://${this.host}:${this.port}/info`, { signal: AbortSignal.timeout(400) });
      return r.ok ? numberIn(Buffer.from(await r.arrayBuffer()), 'statusFlags') : null;
    } catch { return null; }
  }

  async input() {
    try { return String((await this.tv.request('GET', '/menu_native/dynamic/tv_settings/devices/current_input')).ITEMS?.[0]?.VALUE ?? ''); } catch { return ''; }
  }

  /** Call now and then while nobody is using AirPlay, to learn which flags are always on. */
  async rest() { const f = await this.flags(); if (f !== null && !(f & RECEIVING)) this.idle = this.idle === null ? f : this.idle & f; }

  async active() {
    const [f, input] = await Promise.all([this.flags(), this.input()]);
    this.last = `flags ${f === null ? 'none' : '0x' + f.toString(16)}, usual ${this.idle === null ? 'none' : '0x' + this.idle.toString(16)}, input ${input || 'none'}`;
    return /air ?play/i.test(input) || (f !== null && (!!(f & RECEIVING) || (!!(f & RELAY) && this.idle !== null && !(this.idle & RELAY))));
  }
}
