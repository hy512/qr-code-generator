import { spawn } from 'child_process';
import { PNG } from 'pngjs';

const jsQR = require('jsqr') as typeof import('jsqr').default;

const POWERSHELL_READ_TIMEOUT_MS = 15000;
const MAX_CLIPBOARD_IMAGE_BYTES = 64 * 1024 * 1024;

// Windows 下通过 PowerShell 读取剪贴板图片并转成 PNG 输出到 stdout
const READ_CLIPBOARD_IMAGE_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '$img = [System.Windows.Forms.Clipboard]::GetImage()',
  'if ($null -eq $img) {',
  "  $pngData = [System.Windows.Forms.Clipboard]::GetData('PNG')",
  '  if ($pngData -is [byte[]]) {',
  '    $bytes = $pngData',
  '  } elseif ($pngData -is [System.IO.MemoryStream]) {',
  '    $bytes = $pngData.ToArray()',
  '  } else {',
  "    [Console]::Error.WriteLine('NO_IMAGE')",
  '    exit 2',
  '  }',
  '} else {',
  '  $ms = New-Object System.IO.MemoryStream',
  '  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
  '  $bytes = $ms.ToArray()',
  '}',
  '[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)',
  'exit 0',
].join('\n');

export class QRImageDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QRImageDecodeError';
  }
}

export function decodeQRCodeFromPng(pngBuffer: Buffer): string {
  let png: PNG;
  try {
    png = PNG.sync.read(pngBuffer);
  } catch {
    throw new QRImageDecodeError('Image data is not a valid PNG image.');
  }
  const result = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, {
    inversionAttempts: 'attemptBoth',
  });
  if (!result || !result.data) {
    throw new QRImageDecodeError('No QR Code found in the image.');
  }
  return result.data;
}

export function readClipboardImagePng(): Promise<Buffer | undefined> {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Reading images from the clipboard is only supported on Windows.'));
  }
  return new Promise((resolve, reject) => {
    const encodedScript = Buffer.from(READ_CLIPBOARD_IMAGE_SCRIPT, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Sta',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodedScript,
      ],
      { windowsHide: true }
    );

    const stdoutChunks: Uint8Array[] = [];
    const stderrChunks: Uint8Array[] = [];
    let totalBytes = 0;
    let finished = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (action: () => void) => {
      if (finished) {
        return;
      }
      finished = true;
      if (timer) {
        clearTimeout(timer);
      }
      action();
    };

    timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error('Timed out reading the clipboard.')));
    }, POWERSHELL_READ_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_CLIPBOARD_IMAGE_BYTES) {
        child.kill();
        finish(() => reject(new Error('Clipboard image is too large.')));
        return;
      }
      stdoutChunks.push(new Uint8Array(chunk));
    });
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(new Uint8Array(chunk)));
    child.on('error', (err) => finish(() => reject(err)));
    child.on('close', (code) => {
      if (code === 0) {
        finish(() => resolve(Buffer.concat(stdoutChunks)));
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code === 2 || /NO_IMAGE/.test(stderrText)) {
        finish(() => resolve(undefined));
        return;
      }
      finish(() => reject(new Error(stderrText || `PowerShell exited with code ${code}`)));
    });
  });
}
