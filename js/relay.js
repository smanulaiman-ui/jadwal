/* Jadwal - second party relay: the free public MQTT broker at HiveMQ, used alongside ntfy.sh
 * so a party carries on when one of the two cannot be reached.
 *
 * Anyone can listen to everything on a public broker, so messages are AES-GCM encrypted and the topic
 * does not contain the party code: both are derived from the code with PBKDF2. This stops casual
 * snooping, not someone willing to try every 4-letter code.
 * Each phone keeps its latest message on its own topic (MQTT "retained", expiring after 12 h), so late
 * joiners see everyone. Only the little of MQTT 5 that this needs is implemented.
 */
(function (root) {
  'use strict';
  const URL_ = 'wss://broker.hivemq.com:8884/mqtt';
  const EXPIRY_S = 12 * 3600, PING_MS = 25000, SILENT_MS = 70000;
  const enc = new TextEncoder(), dec = new TextDecoder();

  function varint(n) {
    const out = [];
    do { let d = n % 128; n = Math.floor(n / 128); out.push(n ? d | 128 : d); } while (n);
    return out;
  }
  /** Read a variable-length number at i: [value, next index], or null if the bytes are not all here yet. */
  function readVarint(b, i) {
    let value = 0, mult = 1, d;
    do { if (i >= b.length) return null; d = b[i++]; value += (d & 127) * mult; mult *= 128; } while (d & 128);
    return [value, i];
  }
  const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  const packet = (type, body) => new Uint8Array([type, ...varint(body.length), ...body]);

  async function derive(code) {
    const base = await root.crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await root.crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('jadwal-party-v1'), iterations: 100000 }, base, 384));
    return {
      topic: 'jadwal/' + Array.from(bits.slice(0, 16), (x) => x.toString(16).padStart(2, '0')).join(''),
      key: await root.crypto.subtle.importKey('raw', bits.slice(16), 'AES-GCM', false, ['encrypt', 'decrypt']),
    };
  }

  class Link {
    /** opts: { code, id, onMessage(message, kept), onState(), latest() -> my newest message } */
    constructor(opts) {
      this.o = opts; this.up = false; this.closed = false; this.retries = 0; this.queue = Promise.resolve();
      this.ready = derive(opts.code);
    }
    static supported() { return !!(root.WebSocket && root.crypto && root.crypto.subtle); }

    async connect() {
      const keys = await this.ready;
      if (this.closed) return;
      this.drop();
      const ws = this.ws = new root.WebSocket(this.o.url || URL_, 'mqtt');
      ws.binaryType = 'arraybuffer';
      let buf = [];
      this.heard = Date.now();
      const current = () => ws === this.ws && !this.closed;
      const lost = () => {
        if (!current()) return;
        this.drop();
        this.rc = setTimeout(() => this.connect(), Math.min(30000, 2000 * 2 ** this.retries++));
        this.o.onState();
      };
      ws.onerror = ws.onclose = lost;
      ws.onopen = () => {
        const clientId = 'jd' + this.o.id + Math.random().toString(36).slice(2, 6);
        ws.send(packet(0x10, [...str('MQTT'), 5, 2, 0, 60, 0, ...str(clientId)]));   // clean start, 60 s keep-alive
      };
      ws.onmessage = (e) => {
        if (!current()) return;
        this.heard = Date.now();
        buf.push(...new Uint8Array(e.data));
        for (;;) {
          const head = readVarint(buf, 1);
          if (!head || buf.length < head[1] + head[0]) return;
          const first = buf[0], body = buf.slice(head[1], head[1] + head[0]);
          buf = buf.slice(head[1] + head[0]);
          if (first >> 4 === 2) {                               // CONNACK
            if (body[1] !== 0) return lost();
            ws.send(packet(0x82, [0, 1, 0, ...str(keys.topic + '/+'), 0]));
          } else if (first >> 4 === 9) {                        // SUBACK: listening now
            this.up = true; this.retries = 0;
            const mine = this.o.latest();
            if (mine) this.send(mine);
            this.o.onState();
          } else if (first >> 4 === 3) {                        // PUBLISH (quality 0, so no packet id)
            const topicLen = (body[0] << 8) | body[1], props = readVarint(body, 2 + topicLen);
            if (props) this.open(keys, new Uint8Array(body.slice(props[1] + props[0])), !!(first & 1));
          }
        }
      };
      this.ping = setInterval(() => {
        if (Date.now() - this.heard > SILENT_MS) return lost();     // looks open but is dead
        if (ws.readyState === 1) ws.send(new Uint8Array([0xc0, 0]));
      }, PING_MS);
    }

    async open(keys, data, kept) {
      try {
        const plain = await root.crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, keys.key, data.slice(12));
        this.o.onMessage(JSON.parse(dec.decode(plain)), kept);
      } catch (e) { /* not one of ours, or damaged */ }
    }

    /** Encrypt and keep this as my latest message. Sends stay in order. */
    send(message) {
      return (this.queue = this.queue.then(async () => {
        const keys = await this.ready;
        const iv = root.crypto.getRandomValues(new Uint8Array(12));
        const sealed = new Uint8Array(await root.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.key, enc.encode(JSON.stringify(message))));
        if (!this.ws || this.ws.readyState !== 1) return false;
        const expiry = [2, (EXPIRY_S >>> 24) & 255, (EXPIRY_S >>> 16) & 255, (EXPIRY_S >>> 8) & 255, EXPIRY_S & 255];
        this.ws.send(packet(0x31, [...str(keys.topic + '/' + this.o.id), expiry.length, ...expiry, ...iv, ...sealed]));
        return true;
      }).catch(() => false));
    }

    drop() {
      this.up = false;
      clearInterval(this.ping); clearTimeout(this.rc);
      const ws = this.ws; this.ws = null;
      if (ws) { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; try { ws.close(); } catch (e) { /* already gone */ } }
    }

    /** Say goodbye (replacing my kept location), then disconnect. */
    close(goodbye) {
      const done = () => { this.closed = true; this.drop(); };
      if (goodbye) this.send(goodbye).then(done); else done();
    }
  }

  root.JadwalRelay = { Link };
})(typeof window !== 'undefined' ? window : globalThis);
