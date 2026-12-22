import * as vscode from 'vscode';
import {
  compressForQRCode,
  decompressFromQRCode,
  generateQRCode,
  isCompressedPayload,
  QR_CODE_MAX_BYTES,
  QRCodeTooLongError,
} from './utils';
import { decodeQRCodeFromPng, readClipboardImagePng } from './qrImage';

const LAST_QR_CODE_TEXT_KEY = 'lastQRCodeText';
const SAVED_QR_CODES_KEY = 'savedQRCodes';
const MAX_SAVED_QR_CODES = 10;
// 检查编辑器全文/剪贴板是否像压缩载荷时的最大长度，避免大文本卡顿
const MAX_INPUT_INSPECTION_LENGTH = 1024 * 1024;

interface SavedQRCode {
  id: string;
  text: string;
  imagePath: string;
}

interface WebviewMessage {
  command?: string;
  text?: string;
  imagePath?: string;
  id?: string;
}

type PanelMode = 'normal' | 'compressed';

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;

  const getSavedList = (): SavedQRCode[] =>
    context.globalState.get<SavedQRCode[]>(SAVED_QR_CODES_KEY, []);

  const updateSavedList = (list: SavedQRCode[]) =>
    context.globalState.update(SAVED_QR_CODES_KEY, list);

  const postSavedList = () => {
    panel?.webview.postMessage({
      command: 'updateSavedList',
      list: getSavedList(),
      max: MAX_SAVED_QR_CODES,
    });
  };

  let panelMode: PanelMode = 'normal';

  const handleWebviewMessage = (message: WebviewMessage) => {
    if (message.command === 'generateQRCodeCmd') {
      if (message.text) {
        // 缓存本次用于生成二维码的文本（长文本压缩模式不覆盖）
        if (panelMode === 'normal') {
          context.globalState.update(LAST_QR_CODE_TEXT_KEY, message.text);
        }
        generateQRCode(message.text)
          .then((data) => {
            // 生成二维码后，将二维码图片路径发送给Webview
            panel?.webview.postMessage({ command: 'showQRCode', imagePath: data });
          })
          .catch((err: unknown) => {
            if (err instanceof QRCodeTooLongError) {
              vscode.window.showErrorMessage(formatTooLongMessage(err));
            } else {
              const detail = err instanceof Error && err.message ? `: ${err.message}` : '.';
              vscode.window.showErrorMessage(`Failed to generate QR Code${detail}`);
            }
          });
      } else {
        vscode.window.showWarningMessage('Please enter a URL.');
      }
    }
    if (message.command === 'saveQRCode') {
      if (!message.text || !message.imagePath) {
        vscode.window.showWarningMessage('Please generate a QR Code first.');
        return;
      }
      const list = getSavedList();
      const existingIndex = list.findIndex((item) => item.text === message.text);
      let nextList: SavedQRCode[];
      let infoMessage: string;
      if (existingIndex >= 0) {
        const [existing] = list.splice(existingIndex, 1);
        nextList = [existing, ...list];
        infoMessage = 'QR Code already saved. Moved to top.';
      } else {
        const newItem: SavedQRCode = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          text: message.text,
          imagePath: message.imagePath,
        };
        nextList = [newItem, ...list].slice(0, MAX_SAVED_QR_CODES);
        infoMessage = 'QR Code saved.';
      }
      updateSavedList(nextList).then(() => {
        postSavedList();
        vscode.window.showInformationMessage(infoMessage);
      });
    }
    if (message.command === 'deleteQRCode') {
      const list = getSavedList().filter((item) => item.id !== message.id);
      updateSavedList(list).then(() => {
        postSavedList();
        vscode.window.showInformationMessage('Saved QR Code deleted.');
      });
    }
    if (message.command === 'requestSavedList') {
      postSavedList();
    }
    if (message.command === 'copySuccess') {
      vscode.window.showInformationMessage('QR Code image copied to clipboard!');
    }
    if (message.command === 'copyError') {
      vscode.window.showErrorMessage('Failed to copy QR Code to clipboard');
    }
    if (message.command === 'copyTextSuccess') {
      vscode.window.showInformationMessage('Text copied to clipboard!');
    }
    if (message.command === 'copyTextError') {
      vscode.window.showErrorMessage('Failed to copy text to clipboard');
    }
    if (message.command === 'generateSuccess') {
      vscode.window.showInformationMessage('QR Code generated.');
    }
  };

  const ensurePanel = (title: string, mode: PanelMode): vscode.WebviewPanel => {
    if (!panel) {
      // 创建一个Webview面板
      panel = vscode.window.createWebviewPanel(
        'qrCodeGenerator',
        title,
        vscode.ViewColumn.Beside, // 拆分编辑器
        {
          enableScripts: true,
          retainContextWhenHidden: true,
        }
      );

      // 监听Webview被关闭时，重置panel为undefined
      panel.onDidDispose(() => {
        panel = undefined;
      });

      // 监听Webview发出的消息（只注册一次，避免复用面板时重复触发）
      panel.webview.onDidReceiveMessage(handleWebviewMessage);
    }
    panel.title = title;
    panelMode = mode;
    return panel;
  };

  const openQRCodePanel = (defaultValue: string, title: string, mode: PanelMode) => {
    const currentPanel = ensurePanel(title, mode);
    currentPanel.webview.html = getWebviewContent(defaultValue);
    currentPanel.reveal(undefined, true);
  };

  const generateDisposable = vscode.commands.registerCommand('extension.generateQRCode', () => {
    const editor = vscode.window.activeTextEditor;
    const selectedText = editor?.document.getText(editor.selection);
    const lastText = context.globalState.get<string>(LAST_QR_CODE_TEXT_KEY, '');
    openQRCodePanel(selectedText || lastText, 'QRCode Generator', 'normal');
  });

  const generateCompressedDisposable = vscode.commands.registerCommand(
    'extension.generateCompressedQRCode',
    () => {
      const editor = vscode.window.activeTextEditor;
      const selectedText = editor?.document.getText(editor.selection);
      const lastText = context.globalState.get<string>(LAST_QR_CODE_TEXT_KEY, '');
      const sourceText = selectedText || lastText;
      if (!sourceText) {
        vscode.window.showWarningMessage('Please select the text to generate a QR Code.');
        return;
      }
      const compressed = compressForQRCode(sourceText);
      if (compressed.length > QR_CODE_MAX_BYTES) {
        vscode.window.showErrorMessage(
          `Compressed content is still too long for a QR Code: original ${sourceText.length} chars, compressed Base64 ${compressed.length} chars, maximum is ${QR_CODE_MAX_BYTES} bytes. Shorten the content or split it into multiple QR Codes.`
        );
        return;
      }
      openQRCodePanel(compressed, 'QRCode Generator (Long Text)', 'compressed');
    }
  );

  const decodeDisposable = vscode.commands.registerCommand(
    'extension.decodeCompressedQRCode',
    async () => {
      const input = await resolveDecodeInput();
      if (!input) {
        vscode.window.showWarningMessage('Please select the content to decode.');
        return;
      }
      try {
        const text = decompressFromQRCode(input);
        await showDecodedText(text);
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to decode content: ${toErrorMessage(err)}`);
      }
    }
  );

  const decodeImageDisposable = vscode.commands.registerCommand(
    'extension.decodeQRCodeImageFromClipboard',
    async () => {
      await decodeClipboardImage(false);
    }
  );

  const decodeCompressedImageDisposable = vscode.commands.registerCommand(
    'extension.decodeCompressedQRCodeImageFromClipboard',
    async () => {
      await decodeClipboardImage(true);
    }
  );

  context.subscriptions.push(
    generateDisposable,
    generateCompressedDisposable,
    decodeDisposable,
    decodeImageDisposable,
    decodeCompressedImageDisposable
  );
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Unknown error';
}

async function showDecodedText(text: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({
    content: text,
    language: 'plaintext',
  });
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.showInformationMessage(`Decoded ${text.length} characters.`);
}

async function decodeImageToText(
  pngBuffer: Buffer,
  decompress: boolean
): Promise<{ text?: string; error?: string }> {
  let rawText: string;
  try {
    rawText = decodeQRCodeFromPng(pngBuffer);
  } catch (err) {
    return { error: `Failed to decode QR Code image: ${toErrorMessage(err)}` };
  }
  try {
    const text = decompress ? decompressFromQRCode(rawText) : rawText;
    return { text };
  } catch (err) {
    return { error: `Failed to decode content: ${toErrorMessage(err)}` };
  }
}

async function decodeClipboardImage(decompress: boolean): Promise<void> {
  if (process.platform !== 'win32') {
    // 非 Windows 平台没有可直接调用的系统剪贴板图片接口，打开 Webview 让用户粘贴一次图片
    openPasteImagePanel(decompress);
    return;
  }

  let pngBuffer: Buffer | undefined;
  try {
    pngBuffer = await readClipboardImagePng();
  } catch (err) {
    vscode.window.showErrorMessage(`Failed to read image from clipboard: ${toErrorMessage(err)}`);
    return;
  }
  if (!pngBuffer) {
    vscode.window.showWarningMessage('Clipboard does not contain an image.');
    return;
  }

  const result = await decodeImageToText(pngBuffer, decompress);
  if (result.error || result.text === undefined) {
    vscode.window.showErrorMessage(result.error ?? 'Failed to decode QR Code image.');
    return;
  }
  await showDecodedText(result.text);
}

function openPasteImagePanel(decompress: boolean): void {
  const title = decompress
    ? 'Decode Compressed QR Code Image'
    : 'Decode QR Code Image';
  const panel = vscode.window.createWebviewPanel(
    'qrCodeImageDecoder',
    title,
    vscode.ViewColumn.Beside,
    { enableScripts: true }
  );
  panel.webview.html = getPasteImageWebviewContent();

  panel.webview.onDidReceiveMessage(async (message: { command?: string; dataUrl?: string }) => {
    if (message.command !== 'clipboardImage' || typeof message.dataUrl !== 'string') {
      return;
    }
    const base64 = message.dataUrl.replace(/^data:image\/png;base64,/, '');
    const pngBuffer = Buffer.from(base64, 'base64');
    const result = await decodeImageToText(pngBuffer, decompress);
    if (result.error || result.text === undefined) {
      panel.webview.postMessage({
        command: 'decodeError',
        message: result.error ?? 'Failed to decode QR Code image.',
      });
      return;
    }
    panel.dispose();
    await showDecodedText(result.text);
  });
}

function getPasteImageWebviewContent(): string {
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <title>Decode QR Code Image</title>
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 24px 20px;
          font-family: var(--vscode-font-family);
          font-size: var(--vscode-font-size);
          color: var(--vscode-foreground);
          background: var(--vscode-editor-background);
        }
        .container {
          max-width: 560px;
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        #pasteZone {
          min-height: 180px;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 20px;
          border: 1px dashed var(--vscode-widget-border, var(--vscode-input-border, rgba(128,128,128,0.35)));
          border-radius: 8px;
          color: var(--vscode-descriptionForeground);
          cursor: text;
          outline: none;
        }
        #pasteZone:focus {
          border-color: var(--vscode-focusBorder);
        }
        #status {
          min-height: 20px;
          font-size: 12px;
          color: var(--vscode-descriptionForeground);
          word-break: break-word;
        }
        #status.error {
          color: var(--vscode-errorForeground, #f48771);
        }
      </style>
    </head>
    <body>
      <div class="container">
        <div id="pasteZone" tabindex="0">Press Ctrl+V (Cmd+V on macOS) to paste a QR Code image from the clipboard</div>
        <div id="status"></div>
      </div>
      <script>
        const vscode = acquireVsCodeApi();
        const pasteZone = document.getElementById('pasteZone');
        const statusEl = document.getElementById('status');

        function setStatus(message, isError) {
          statusEl.textContent = message;
          statusEl.className = isError ? 'error' : '';
        }

        function fileToPngDataUrl(file) {
          return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
              try {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth;
                canvas.height = img.naturalHeight;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0);
                resolve(canvas.toDataURL('image/png'));
              } catch (err) {
                reject(err);
              } finally {
                URL.revokeObjectURL(url);
              }
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              reject(new Error('Unsupported image format.'));
            };
            img.src = url;
          });
        }

        window.addEventListener('paste', async event => {
          const items = event.clipboardData ? Array.from(event.clipboardData.items) : [];
          const imageItem = items.find(item => item.type && item.type.indexOf('image/') === 0);
          if (!imageItem) {
            setStatus('Clipboard does not contain an image.', true);
            return;
          }
          const file = imageItem.getAsFile();
          if (!file) {
            setStatus('Clipboard does not contain an image.', true);
            return;
          }
          setStatus('Decoding...', false);
          try {
            const dataUrl = await fileToPngDataUrl(file);
            vscode.postMessage({ command: 'clipboardImage', dataUrl });
          } catch (err) {
            setStatus('Failed to read the clipboard image: ' + (err && err.message ? err.message : err), true);
          }
        });

        window.addEventListener('message', event => {
          const message = event.data;
          if (message.command === 'decodeError') {
            setStatus(message.message || 'Failed to decode QR Code image.', true);
          }
        });

        pasteZone.addEventListener('click', () => pasteZone.focus());
        pasteZone.focus();
      </script>
    </body>
    </html>
  `;
}

function formatTooLongMessage(err: QRCodeTooLongError): string {
  return (
    `Content is too long for a QR Code: ${err.charCount} chars (~${err.byteLength} bytes UTF-8). ` +
    `Maximum capacity at error correction L is ${err.maxBytes} bytes (byte mode), ` +
    '4296 chars (alphanumeric) or 7089 digits (numeric). ' +
    'Shorten the content or use "Generate QR Code (Long Text)".'
  );
}

async function resolveDecodeInput(): Promise<string | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor) {
    // 1. 有选中文本时优先使用选中内容（不再回退，避免误解码其他内容）
    const selectedText = editor.document.getText(editor.selection);
    if (selectedText.trim()) {
      return selectedText;
    }
    // 2. 没有选中文本时检查当前编辑器全文
    const documentText = editor.document.getText();
    if (
      documentText.length <= MAX_INPUT_INSPECTION_LENGTH &&
      isCompressedPayload(documentText)
    ) {
      return documentText;
    }
  }
  // 3. 检查剪贴板
  const clipboardText = await vscode.env.clipboard.readText();
  if (
    clipboardText.length <= MAX_INPUT_INSPECTION_LENGTH &&
    isCompressedPayload(clipboardText)
  ) {
    return clipboardText;
  }
  return undefined;
}

function escapeHtmlForServer(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getWebviewContent(defaultValue: string = '') {
  const safeDefault = escapeHtmlForServer(defaultValue);
  const initialValueJSON = JSON.stringify(defaultValue);
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Generate QR Code</title>
      <style>
        * { box-sizing: border-box; }

        body {
          margin: 0;
          padding: 24px 20px 180px;
          font-family: var(--vscode-font-family);
          font-size: var(--vscode-font-size);
          color: var(--vscode-foreground);
          background: var(--vscode-editor-background);
        }

        .container {
          max-width: 560px;
          margin: 0 auto;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }

        .input-wrapper {
          position: relative;
          border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent));
          border-radius: 6px;
          background: var(--vscode-input-background);
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .input-wrapper:focus-within {
          border-color: var(--vscode-focusBorder);
          box-shadow: 0 0 0 1px var(--vscode-focusBorder);
        }
        #urlInput {
          width: 100%;
          padding: 10px 12px;
          font-family: var(--vscode-font-family);
          font-size: 13px;
          line-height: 1.5;
          color: var(--vscode-input-foreground);
          background: transparent;
          border: none;
          outline: none;
          resize: none;
          min-height: 96px;
        }
        #urlInput::placeholder {
          color: var(--vscode-input-placeholderForeground);
        }

        .actions {
          display: flex;
          gap: 8px;
        }
        button {
          flex: 1;
          padding: 8px 14px;
          font-family: var(--vscode-font-family);
          font-size: 13px;
          font-weight: 500;
          line-height: 1.4;
          border-radius: 4px;
          border: 1px solid transparent;
          cursor: pointer;
          transition: background 0.15s ease, opacity 0.15s ease;
        }
        button.primary {
          color: var(--vscode-button-foreground);
          background: var(--vscode-button-background);
        }
        button.primary:hover:not(:disabled) {
          background: var(--vscode-button-hoverBackground);
        }
        button.secondary {
          color: var(--vscode-button-secondaryForeground);
          background: var(--vscode-button-secondaryBackground);
        }
        button.secondary:hover:not(:disabled) {
          background: var(--vscode-button-secondaryHoverBackground);
        }
        button:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .qr-card {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 12px;
          min-height: 240px;
          padding: 20px;
          border: 1px dashed var(--vscode-widget-border, var(--vscode-input-border, rgba(128,128,128,0.3)));
          border-radius: 8px;
          background: var(--vscode-editorWidget-background, transparent);
        }
        .qr-card img {
          max-width: 220px;
          width: 100%;
          height: auto;
          border-radius: 6px;
          cursor: pointer;
          background: #fff;
          padding: 8px;
        }
        .qr-result {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
          width: 100%;
        }
        .qr-toolbar {
          display: flex;
          gap: 8px;
        }
        .qr-toolbar button {
          flex: 0 0 auto;
          padding: 4px 12px;
          font-size: 12px;
        }

        .qr-zoom-overlay {
          position: fixed;
          inset: 0;
          z-index: 1000;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 12px;
          padding: 16px;
          background: rgba(0, 0, 0, 0.82);
          user-select: none;
        }
        .qr-zoom-overlay[hidden] {
          display: none;
        }
        .qr-zoom-stage {
          position: relative;
          flex: 1 1 auto;
          width: 100%;
          min-height: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
          touch-action: none;
          cursor: zoom-in;
        }
        .qr-zoom-stage.zoomed {
          cursor: grab;
        }
        .qr-zoom-stage.dragging {
          cursor: grabbing;
        }
        .qr-zoom-stage img {
          display: block;
          flex: 0 0 auto;
          max-width: none;
          background: #fff;
          border-radius: 6px;
          image-rendering: pixelated;
          transform-origin: center center;
          will-change: transform;
          -webkit-user-drag: none;
        }
        .qr-zoom-controls {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 8px;
          background: rgba(30, 30, 30, 0.85);
          color: #fff;
          font-size: 12px;
        }
        .qr-zoom-controls button {
          flex: 0 0 auto;
          padding: 4px 10px;
          font-size: 12px;
          border-radius: 4px;
          color: var(--vscode-button-secondaryForeground, #fff);
          background: var(--vscode-button-secondaryBackground, rgba(255, 255, 255, 0.15));
        }
        .qr-zoom-controls button:hover:not(:disabled) {
          background: var(--vscode-button-secondaryHoverBackground, rgba(255, 255, 255, 0.25));
        }
        .qr-zoom-level {
          min-width: 48px;
          text-align: center;
          font-variant-numeric: tabular-nums;
        }
        .qr-placeholder {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          color: var(--vscode-descriptionForeground);
          font-size: 12px;
          text-align: center;
          user-select: none;
        }
        .qr-placeholder .icon {
          width: 48px;
          height: 48px;
          border-radius: 8px;
          border: 1px dashed currentColor;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 22px;
          opacity: 0.6;
        }

        .saved-section {
          margin-top: 8px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .saved-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.5px;
          text-transform: uppercase;
          color: var(--vscode-descriptionForeground);
        }
        #savedCount {
          font-weight: 400;
          letter-spacing: normal;
          text-transform: none;
          padding: 2px 8px;
          border-radius: 10px;
          background: var(--vscode-badge-background);
          color: var(--vscode-badge-foreground);
          font-size: 11px;
        }
        #savedList {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .saved-item {
          position: relative;
          padding: 6px 8px 6px 10px;
          border: 1px solid transparent;
          border-radius: 4px;
          background: transparent;
          display: flex;
          align-items: center;
          gap: 8px;
          transition: border-color 0.15s ease, background 0.15s ease;
        }
        .saved-item:hover {
          border-color: var(--vscode-widget-border, var(--vscode-input-border, rgba(128,128,128,0.25)));
          background: var(--vscode-list-hoverBackground);
        }
        .saved-text {
          flex: 1;
          min-width: 0;
          font-size: 12px;
          line-height: 1.4;
          color: var(--vscode-foreground);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          opacity: 0.9;
          cursor: pointer;
          padding: 2px 6px;
          margin: -2px -6px;
          border-radius: 3px;
          transition: background 0.15s ease, opacity 0.15s ease;
        }
        .saved-text:hover {
          opacity: 1;
          background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15));
        }
        .saved-text.copied {
          background: var(--vscode-inputValidation-infoBackground, rgba(64,156,255,0.18));
          color: var(--vscode-foreground);
        }
        .qr-thumb {
          position: relative;
          flex-shrink: 0;
          width: 24px;
          height: 24px;
          border-radius: 4px;
          color: var(--vscode-descriptionForeground);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .qr-thumb:hover {
          background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.15));
          color: var(--vscode-foreground);
        }
        .qr-thumb svg {
          width: 16px;
          height: 16px;
          display: block;
        }
        .qr-preview {
          position: absolute;
          right: 0;
          top: calc(100% + 6px);
          z-index: 10;
          width: 172px;
          height: 172px;
          padding: 6px;
          background: #fff;
          border-radius: 6px;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
          opacity: 0;
          visibility: hidden;
          transform: translateY(-4px);
          transition: opacity 0.15s ease, transform 0.15s ease, visibility 0.15s ease;
          pointer-events: none;
        }
        .qr-thumb:hover .qr-preview,
        .qr-thumb:focus-visible .qr-preview {
          opacity: 1;
          visibility: visible;
          transform: translateY(0);
          pointer-events: auto;
        }
        .qr-preview img {
          display: block;
          width: 160px;
          height: 160px;
          max-width: none;
          cursor: pointer;
        }
        .delete-btn {
          flex: 0 0 24px;
          width: 24px;
          height: 24px;
          padding: 0;
          font-size: 14px;
          line-height: 1;
          border-radius: 4px;
          background: transparent;
          color: var(--vscode-descriptionForeground);
          border: none;
          cursor: pointer;
          opacity: 0;
          transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease;
        }
        .saved-item:hover .delete-btn {
          opacity: 1;
        }
        .delete-btn:hover {
          color: var(--vscode-errorForeground, #f48771);
          background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground));
        }

        #emptyTip {
          padding: 24px 0;
          text-align: center;
          font-size: 12px;
          color: var(--vscode-descriptionForeground);
        }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="input-wrapper">
          <textarea id="urlInput" rows="4" placeholder="Enter text or URL to generate QR Code">${safeDefault}</textarea>
        </div>

        <div class="actions">
          <button id="generateButton" class="primary" title="Generate QR Code (Enter)">Generate</button>
          <button id="saveButton" class="secondary" title="Save current QR Code to the list below">Save</button>
        </div>

        <div id="qrCodeContainer" class="qr-card">
          <div class="qr-placeholder" id="qrPlaceholder">
            <div class="icon">▦</div>
            <div>QR Code will appear here</div>
          </div>
        </div>

        <div class="saved-section">
          <div class="saved-header">
            <span>Saved</span>
            <span id="savedCount">0 / 10</span>
          </div>
          <div id="savedList"></div>
          <div id="emptyTip">No saved QR codes yet.</div>
        </div>
      </div>

      <div id="qrZoomOverlay" class="qr-zoom-overlay" hidden>
        <div id="qrZoomStage" class="qr-zoom-stage">
          <img id="qrZoomImage" alt="QR Code" draggable="false" />
        </div>
        <div class="qr-zoom-controls">
          <button id="zoomOutButton" class="secondary" title="Zoom out">−</button>
          <span id="zoomLevel" class="qr-zoom-level">100%</span>
          <button id="zoomInButton" class="secondary" title="Zoom in">+</button>
          <button id="zoomFitButton" class="secondary" title="Fit to window">Fit</button>
          <button id="zoomCloseButton" class="secondary" title="Close (Esc)">Close</button>
        </div>
      </div>

      <script>
        const vscode = acquireVsCodeApi();
        const urlInput = document.getElementById('urlInput');
        const qrCodeContainer = document.getElementById('qrCodeContainer');
        const saveButton = document.getElementById('saveButton');
        const savedList = document.getElementById('savedList');
        const savedCount = document.getElementById('savedCount');
        const emptyTip = document.getElementById('emptyTip');
        const zoomOverlay = document.getElementById('qrZoomOverlay');
        const zoomStage = document.getElementById('qrZoomStage');
        const zoomImage = document.getElementById('qrZoomImage');
        const zoomLevel = document.getElementById('zoomLevel');

        let currentImagePath = '';
        let currentText = '';
        let maxSaved = 10;
        let savedListData = [];

        function escapeHtml(str) {
          return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
        }

        const qrPlaceholderHTML = '<div class="qr-placeholder"><div class="icon">\u25A6</div><div>QR Code will appear here</div></div>';

        function showPlaceholder() {
          closeZoom();
          qrCodeContainer.innerHTML = qrPlaceholderHTML;
        }

        function renderQRCode(imagePath) {
          qrCodeContainer.innerHTML = '';

          const result = document.createElement('div');
          result.className = 'qr-result';

          const img = document.createElement('img');
          img.src = imagePath;
          img.alt = 'QR Code';
          img.title = 'Click to enlarge';
          img.addEventListener('click', () => openZoom(imagePath));

          const toolbar = document.createElement('div');
          toolbar.className = 'qr-toolbar';

          const enlargeButton = document.createElement('button');
          enlargeButton.className = 'secondary';
          enlargeButton.textContent = 'Enlarge';
          enlargeButton.title = 'Enlarge QR Code';
          enlargeButton.addEventListener('click', () => openZoom(imagePath));

          const copyButton = document.createElement('button');
          copyButton.className = 'secondary';
          copyButton.textContent = 'Copy';
          copyButton.title = 'Copy QR image to clipboard';
          copyButton.addEventListener('click', () => copyToClipboard(imagePath));

          toolbar.appendChild(enlargeButton);
          toolbar.appendChild(copyButton);
          result.appendChild(img);
          result.appendChild(toolbar);
          qrCodeContainer.appendChild(result);
        }

        // ---- 二维码放大层 ----
        const ZOOM_MIN = 1;
        const ZOOM_MAX = 12;
        const ZOOM_STEP = 1.25;
        let zoomScale = 1;
        let zoomX = 0;
        let zoomY = 0;
        let zoomFitSize = 0;
        let zoomPanning = false;
        let zoomStartX = 0;
        let zoomStartY = 0;
        let zoomOriginX = 0;
        let zoomOriginY = 0;
        let zoomPressedBackdrop = false;

        function computeZoomFitSize() {
          const rect = zoomStage.getBoundingClientRect();
          if (!rect.width || !rect.height) {
            return 0;
          }
          return Math.max(120, Math.floor(Math.min(rect.width, rect.height) * 0.92));
        }

        function clampZoomPan() {
          const rect = zoomStage.getBoundingClientRect();
          const scaledSize = zoomFitSize * zoomScale;
          const maxX = Math.max(0, (scaledSize - rect.width) / 2);
          const maxY = Math.max(0, (scaledSize - rect.height) / 2);
          zoomX = Math.min(maxX, Math.max(-maxX, zoomX));
          zoomY = Math.min(maxY, Math.max(-maxY, zoomY));
        }

        function applyZoomTransform() {
          zoomImage.style.transform = 'translate(' + zoomX + 'px, ' + zoomY + 'px) scale(' + zoomScale + ')';
          zoomLevel.textContent = Math.round(zoomScale * 100) + '%';
          zoomStage.classList.toggle('zoomed', zoomScale > ZOOM_MIN);
        }

        function resetZoomView() {
          zoomFitSize = computeZoomFitSize();
          zoomImage.style.width = zoomFitSize + 'px';
          zoomImage.style.height = zoomFitSize + 'px';
          zoomScale = 1;
          zoomX = 0;
          zoomY = 0;
          applyZoomTransform();
        }

        function setZoom(nextScale, clientX, clientY) {
          const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nextScale));
          if (clamped === zoomScale) {
            return;
          }
          const rect = zoomStage.getBoundingClientRect();
          const centerX = rect.left + rect.width / 2;
          const centerY = rect.top + rect.height / 2;
          const anchorX = (typeof clientX === 'number' ? clientX : centerX) - centerX;
          const anchorY = (typeof clientY === 'number' ? clientY : centerY) - centerY;
          // 保持锚点（鼠标位置或舞台中心）下的图像内容不动
          const ratio = clamped / zoomScale;
          zoomX = anchorX - (anchorX - zoomX) * ratio;
          zoomY = anchorY - (anchorY - zoomY) * ratio;
          zoomScale = clamped;
          clampZoomPan();
          applyZoomTransform();
        }

        function openZoom(src) {
          zoomImage.src = src;
          zoomOverlay.hidden = false;
          document.body.style.overflow = 'hidden';
          resetZoomView();
        }

        function closeZoom() {
          if (zoomOverlay.hidden) {
            return;
          }
          zoomOverlay.hidden = true;
          document.body.style.overflow = '';
          zoomPanning = false;
          zoomStage.classList.remove('dragging');
        }

        zoomStage.addEventListener('wheel', event => {
          if (zoomOverlay.hidden) {
            return;
          }
          event.preventDefault();
          const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
          setZoom(zoomScale * factor, event.clientX, event.clientY);
        }, { passive: false });

        zoomStage.addEventListener('dblclick', event => {
          event.preventDefault();
          resetZoomView();
        });

        zoomOverlay.addEventListener('pointerdown', event => {
          if (event.target === zoomOverlay) {
            zoomPressedBackdrop = true;
          }
        });

        zoomStage.addEventListener('pointerdown', event => {
          // 只有从空白背景按下的点击才关闭放大层，避免拖动/点击图片时误关
          zoomPressedBackdrop = event.target === zoomStage;
          if (event.button !== 0 || zoomOverlay.hidden || zoomScale <= ZOOM_MIN) {
            return;
          }
          if (event.target !== zoomImage) {
            return;
          }
          zoomPanning = true;
          zoomStartX = event.clientX;
          zoomStartY = event.clientY;
          zoomOriginX = zoomX;
          zoomOriginY = zoomY;
          zoomStage.classList.add('dragging');
          zoomStage.setPointerCapture(event.pointerId);
        });

        zoomStage.addEventListener('pointermove', event => {
          if (!zoomPanning) {
            return;
          }
          zoomX = zoomOriginX + (event.clientX - zoomStartX);
          zoomY = zoomOriginY + (event.clientY - zoomStartY);
          clampZoomPan();
          applyZoomTransform();
        });

        function endZoomPan(event) {
          if (!zoomPanning) {
            return;
          }
          zoomPanning = false;
          zoomStage.classList.remove('dragging');
          if (zoomStage.hasPointerCapture(event.pointerId)) {
            zoomStage.releasePointerCapture(event.pointerId);
          }
        }

        zoomStage.addEventListener('pointerup', endZoomPan);
        zoomStage.addEventListener('pointercancel', endZoomPan);

        zoomOverlay.addEventListener('click', event => {
          if (zoomPressedBackdrop && (event.target === zoomOverlay || event.target === zoomStage)) {
            closeZoom();
          }
          zoomPressedBackdrop = false;
        });

        document.getElementById('zoomInButton').addEventListener('click', () => setZoom(zoomScale * ZOOM_STEP));
        document.getElementById('zoomOutButton').addEventListener('click', () => setZoom(zoomScale / ZOOM_STEP));
        document.getElementById('zoomFitButton').addEventListener('click', resetZoomView);
        document.getElementById('zoomCloseButton').addEventListener('click', closeZoom);

        document.addEventListener('keydown', event => {
          if (event.key === 'Escape' && !zoomOverlay.hidden) {
            event.preventDefault();
            closeZoom();
          }
        });

        window.addEventListener('resize', () => {
          if (!zoomOverlay.hidden) {
            resetZoomView();
          }
        });

        function handleGenerateQRCode() {
          const text = urlInput.value;
          if(!text) {
            showPlaceholder();
            currentImagePath = '';
            currentText = '';
            updateSaveButton();
          }
          vscode.postMessage({ command: 'generateQRCodeCmd', text });
        }

        function saveQRCode() {
          vscode.postMessage({
            command: 'saveQRCode',
            text: currentText,
            imagePath: currentImagePath,
          });
        }

        function deleteSaved(id) {
          vscode.postMessage({ command: 'deleteQRCode', id });
        }

        function updateSaveButton() {
          saveButton.disabled = false;
          saveButton.title = '';
        }

        function renderSavedList() {
          savedCount.textContent = savedListData.length + ' / ' + maxSaved;
          if (savedListData.length === 0) {
            savedList.innerHTML = '';
            emptyTip.style.display = 'block';
            return;
          }
          emptyTip.style.display = 'none';
          const qrIconSVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
            '<path d="M2 2h5v5H2V2zm1 1v3h3V3H3zm6-1h5v5H9V2zm1 1v3h3V3h-3zM2 9h5v5H2V9zm1 1v3h3v-3H3zm6 0h1v1H9v-1zm2 0h1v1h-1v-1zm-2 2h1v1H9v-1zm2 0h1v1h-1v-1zm2-2h1v1h-1v-1zm0 2h1v1h-1v-1zm-2 2h1v1h-1v-1zm2 0h1v1h-1v-1zM4 4h1v1H4V4zm7 0h1v1h-1V4zM4 11h1v1H4v-1z"/>' +
            '</svg>';
          savedList.innerHTML = savedListData
            .map((item) => {
              const safeText = escapeHtml(item.text);
              const safeId = escapeHtml(item.id);
              const safeImg = escapeHtml(item.imagePath);
              return \`
                <div class="saved-item" data-id="\${safeId}">
                  <div class="saved-text" title="Click to copy text: \${safeText}" data-action="copyText">\${safeText}</div>
                  <div class="qr-thumb" tabindex="0" title="Hover to preview, click to copy QR image" data-action="copy" data-img="\${safeImg}">
                    \${qrIconSVG}
                    <div class="qr-preview">
                      <img src="\${safeImg}" alt="QR Code" data-action="copy" data-img="\${safeImg}" />
                    </div>
                  </div>
                  <button class="delete-btn" data-action="delete" title="Delete this saved QR Code">×</button>
                </div>
              \`;
            })
            .join('');
        }

        async function copyToClipboard(dataUrl) {
          try {
            const response = await fetch(dataUrl);
            const blob = await response.blob();
            const item = new ClipboardItem({ 'image/png': blob });
            await navigator.clipboard.write([item]);
            vscode.postMessage({ command: 'copySuccess' });
          } catch (error) {
            console.error('Failed to copy:', error);
            vscode.postMessage({ command: 'copyError' });
          }
        }

        async function copyTextToClipboard(text, sourceEl) {
          try {
            await navigator.clipboard.writeText(text);
            vscode.postMessage({ command: 'copyTextSuccess' });
            if (sourceEl) {
              sourceEl.classList.add('copied');
              setTimeout(() => sourceEl.classList.remove('copied'), 600);
            }
          } catch (error) {
            console.error('Failed to copy text:', error);
            vscode.postMessage({ command: 'copyTextError' });
          }
        }

        // 监听插件发出的消息
        window.addEventListener('message', event => {
          const message = event.data;
          if (message.command === 'showQRCode') {
            currentImagePath = message.imagePath;
            currentText = urlInput.value;
            closeZoom();
            renderQRCode(message.imagePath);
            updateSaveButton();
            vscode.postMessage({ command: 'generateSuccess' });
          }
          if (message.command === 'updateSavedList') {
            savedListData = message.list || [];
            if (typeof message.max === 'number') {
              maxSaved = message.max;
            }
            renderSavedList();
            updateSaveButton();
          }
        });

        urlInput.addEventListener('keydown', event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            handleGenerateQRCode();
          }
        });

        document.getElementById('generateButton').addEventListener('click', handleGenerateQRCode);
        saveButton.addEventListener('click', saveQRCode);

        savedList.addEventListener('click', event => {
          const target = event.target;
          if (!(target instanceof Element)) {
            return;
          }
          const actionEl = target.closest('[data-action]');
          if (!actionEl) {
            return;
          }
          const action = actionEl.getAttribute('data-action');
          const itemEl = actionEl.closest('.saved-item');
          if (!itemEl) {
            return;
          }
          if (action === 'delete') {
            const id = itemEl.getAttribute('data-id');
            if (id) {
              deleteSaved(id);
            }
          } else if (action === 'copy') {
            const img = actionEl.getAttribute('data-img');
            if (img) {
              copyToClipboard(img);
            }
          } else if (action === 'copyText') {
            const id = itemEl.getAttribute('data-id');
            const item = savedListData.find((it) => it.id === id);
            if (item) {
              copyTextToClipboard(item.text, actionEl);
            }
          }
        });

        // 请求已保存列表
        vscode.postMessage({ command: 'requestSavedList' });

        // 自动调用一次
        const __initialValue = ${initialValueJSON};
        if (__initialValue) {
          handleGenerateQRCode();
        }
      </script>
    </body>
    </html>
  `;
}

export function deactivate() { }
