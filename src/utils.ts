import * as qrcode from 'qrcode';
import * as zlib from 'zlib';

// 长文本二维码模块数很多，用低容错级别可减少模块数量
const ERROR_CORRECTION_LEVEL = 'L' as const;
// 二维码静区（白边）模块数
const QUIET_ZONE_MODULES = 4;
// 每个模块至少渲染的像素数，保证缩放后边缘依然清晰
const MIN_PIXELS_PER_MODULE = 8;
// 最小图片边长，避免短文本二维码放大后发虚
const MIN_IMAGE_WIDTH = 512;
// 最大图片边长，避免极端长文本生成过大的图片
const MAX_IMAGE_WIDTH = 4096;

// 版本 40、容错级别 L 下各模式的容量上限：
// 数字 7089 字符、大写字母数字 4296 字符、字节 2953 字节
export const QR_CODE_MAX_BYTES = 2953;
// gzip 解压输出上限，防止异常输入占用过多内存
const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;

export class QRCodeTooLongError extends Error {
  constructor(
    public readonly charCount: number,
    public readonly byteLength: number,
    public readonly maxBytes: number = QR_CODE_MAX_BYTES
  ) {
    super(
      `The amount of data is too big to be stored in a QR Code: ${charCount} chars (~${byteLength} bytes), max ${maxBytes} bytes.`
    );
    this.name = 'QRCodeTooLongError';
  }
}

export class InvalidCompressedPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCompressedPayloadError';
  }
}

function isQRCodeTooLongError(err: unknown): boolean {
  return err instanceof Error && /amount of data is too big/i.test(err.message);
}

export async function generateQRCode(text: string): Promise<string> {
  // 先生成矩阵拿到模块数量，再按模块数计算每模块像素数（整数倍，避免边缘模糊）
  let qr: qrcode.QRCode;
  try {
    qr = qrcode.create(text, { errorCorrectionLevel: ERROR_CORRECTION_LEVEL });
  } catch (err) {
    if (isQRCodeTooLongError(err)) {
      throw new QRCodeTooLongError(text.length, Buffer.byteLength(text, 'utf8'));
    }
    throw err;
  }
  const totalModules = qr.modules.size + QUIET_ZONE_MODULES * 2;
  const preferredScale = Math.max(
    MIN_PIXELS_PER_MODULE,
    Math.ceil(MIN_IMAGE_WIDTH / totalModules)
  );
  const maxScale = Math.max(1, Math.floor(MAX_IMAGE_WIDTH / totalModules));
  const scale = Math.min(preferredScale, maxScale);

  return new Promise((resolve, reject) => {
    qrcode.toDataURL(
      text,
      {
        errorCorrectionLevel: ERROR_CORRECTION_LEVEL,
        margin: QUIET_ZONE_MODULES,
        scale,
      },
      (err, url) => {
        if (err) {
          reject(err);
        } else {
          resolve(url);
        }
      }
    );
  });
}

export function compressForQRCode(text: string): string {
  return zlib
    .gzipSync(new Uint8Array(Buffer.from(text, 'utf8')), { level: 9 })
    .toString('base64');
}

function normalizeBase64(input: string): string | undefined {
  const compact = input.replace(/\s+/g, '');
  if (!compact || compact.length % 4 === 1) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    return undefined;
  }
  const padding = (4 - (compact.length % 4)) % 4;
  return compact + '='.repeat(padding);
}

function hasGzipMagic(buffer: Buffer): boolean {
  return buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
}

export function decompressFromQRCode(input: string): string {
  const normalized = normalizeBase64(input);
  if (!normalized) {
    throw new InvalidCompressedPayloadError('Input is not valid Base64.');
  }
  const buffer = Buffer.from(normalized, 'base64');
  if (!hasGzipMagic(buffer)) {
    throw new InvalidCompressedPayloadError('Decoded data is not gzip.');
  }
  try {
    return zlib
      .gunzipSync(new Uint8Array(buffer), { maxOutputLength: MAX_DECOMPRESSED_BYTES })
      .toString('utf8');
  } catch (err) {
    const detail = err instanceof Error && err.message ? err.message : 'Unknown error';
    throw new InvalidCompressedPayloadError(`Failed to decompress content: ${detail}`);
  }
}

export function isCompressedPayload(input: string): boolean {
  const normalized = normalizeBase64(input);
  if (!normalized) {
    return false;
  }
  const buffer = Buffer.from(normalized, 'base64');
  if (!hasGzipMagic(buffer)) {
    return false;
  }
  try {
    zlib.gunzipSync(new Uint8Array(buffer), { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    return true;
  } catch {
    return false;
  }
}
