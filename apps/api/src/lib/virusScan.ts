/**
 * Optional virus scanning of uploads with ClamAV's clamd daemon (INSTREAM over TCP).
 *
 * Off unless CLAMAV_HOST is set. When it is set, scanning fails closed: if clamd cannot be reached,
 * times out or answers with an error, the upload is refused rather than stored unscanned.
 * Nothing but the file bytes is sent to clamd.
 */
import { connect } from 'node:net';

export type ScanResult = { status: 'CLEAN' } | { status: 'INFECTED'; signature: string };
export interface VirusScanner { scan(data: Buffer): Promise<ScanResult> }

export class ScannerUnavailableError extends Error {}

const CHUNK = 64 * 1024;

export class ClamdScanner implements VirusScanner {
  constructor(private readonly host: string, private readonly port: number, private readonly timeoutMs = 15_000) {}

  scan(data: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let settled = false;
      const finish = (fn: () => void) => { if (!settled) { settled = true; socket.destroy(); fn(); } };
      const socket = connect({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs, () => finish(() => reject(new ScannerUnavailableError('virus scanner timed out'))));
      socket.on('error', (err) => finish(() => reject(new ScannerUnavailableError(`virus scanner unreachable: ${err.message}`))));
      socket.on('data', (b: Buffer) => chunks.push(b));
      socket.on('end', () => finish(() => {
        try { resolve(parseReply(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
      }));
      socket.on('close', () => finish(() => reject(new ScannerUnavailableError('virus scanner closed the connection without an answer'))));
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < data.length; i += CHUNK) {
          const part = data.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
      });
    });
  }
}

/** clamd replies "stream: OK", "stream: <signature> FOUND" or "<message> ERROR" (NUL-terminated). */
export function parseReply(raw: string): ScanResult {
  const reply = raw.replace(/\0+$/, '').trim();
  if (/^(stream: )?OK$/.test(reply)) return { status: 'CLEAN' };
  const found = /^(?:stream: )?(.+) FOUND$/.exec(reply);
  if (found) return { status: 'INFECTED', signature: found[1]!.slice(0, 200) };
  throw new ScannerUnavailableError(`virus scanner error: ${reply.slice(0, 200) || 'empty reply'}`);
}

export function scannerFromConfig(c: { CLAMAV_HOST?: string; CLAMAV_PORT: number; CLAMAV_TIMEOUT_MS: number }): VirusScanner | null {
  return c.CLAMAV_HOST ? new ClamdScanner(c.CLAMAV_HOST, c.CLAMAV_PORT, c.CLAMAV_TIMEOUT_MS) : null;
}
