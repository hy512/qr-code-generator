# QRCode Generator

Generate high-resolution QR codes directly in VS Code, and decode QR codes from selected text, the clipboard, or clipboard images. Supports long text via gzip + Base64 compression, and all QR images are generated sharp enough to scan even for dense content.

## Features

- **High-resolution QR images** — each QR module is rendered at 8 px or more (512–4096 px), with error correction level `L` to keep dense QR codes readable. Text is encoded exactly as entered, including spaces and line breaks.
- **Zoomable QR preview** — click the QR image (or **Enlarge**) to open a full-screen overlay: mouse-wheel zoom centered on the cursor, drag to pan, double-click to reset, **Fit**, **Close**, or `Esc` / click the backdrop to close.
- **Copy & Saved list** — copy the QR image to the clipboard or save up to 10 QR codes with their source text.
- **Long text support** — compress content with gzip and encode the Base64 payload, so text that exceeds the raw QR capacity can still fit.
- **Decoding** — decode compressed text, or decode a QR code image straight from the clipboard.

## Commands

All commands are available from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`). Only `Generate QR Code` is also added to the editor context menu (when text is selected).

| Command | Command ID | Input | Output | Notes |
| --- | --- | --- | --- | --- |
| **QRCode: Generate QR Code** | `extension.generateQRCode` | Selected text in the active editor; if nothing is selected, the last generated text. The text box in the panel is editable before generating. | A Webview panel showing the QR code image, with **Enlarge** / **Copy** buttons and a Saved list. | Also in the editor right-click menu when text is selected. Spaces and newlines are preserved. Content over the QR capacity reports an explicit "Content is too long" error (see below). |
| **QRCode: Generate QR Code (Long Text)** | `extension.generateCompressedQRCode` | Selected text, or the last text used by the normal generator. No input box — empty input shows a warning. | A Webview panel titled `QRCode Generator (Long Text)` with the Base64 payload in the text box and the QR code auto-generated. | Compresses UTF-8 text with gzip (level 9) and encodes the Base64 string (plain Base64, no prefix). If the Base64 payload exceeds 2953 bytes, an error reports the original size, compressed size and limit. Does not overwrite the "last text" cache. |
| **QRCode: Decode Compressed QR Code** | `extension.decodeCompressedQRCode` | Priority: (1) selected text in the active editor (used as-is; invalid input errors out and does not fall back); (2) full content of the active editor, if it is valid Base64 + gzip (files over 1 MB are skipped); (3) clipboard, if it is valid Base64 + gzip; otherwise a warning is shown. | A new untitled plain-text document containing the decoded original text, plus `Decoded N characters.` | Decodes Base64 → gzip → UTF-8. No input box. |
| **QRCode: Decode QR Code Image from Clipboard** | `extension.decodeQRCodeImageFromClipboard` | An image containing a QR code in the clipboard. On Windows it is read directly. On other platforms a Webview opens: paste the image with `Ctrl+V` / `Cmd+V`. | A new untitled plain-text document containing the raw QR payload. | Errors distinguish: no image in clipboard, no QR code found, invalid image data. |
| **QRCode: Decode Compressed QR Code Image from Clipboard** | `extension.decodeCompressedQRCodeImageFromClipboard` | Same as above — a clipboard image containing a QR code. | A new untitled plain-text document containing the gzip-decompressed original text. | Pipeline: clipboard image → QR text (Base64) → gzip → UTF-8. Fails clearly if the QR payload is not valid Base64 + gzip. |

## QR Code capacity

The extension uses error correction level `L` and automatically picks the smallest QR version that fits. The maximum capacity (version 40, level L) is:

| Content mode | Capacity |
| --- | --- |
| Numeric only | 7089 characters |
| Uppercase alphanumeric (`0-9 A-Z` and ` $%*+-./:`) | 4296 characters |
| Byte mode (lowercase, symbols, UTF-8 text, Base64) | 2953 bytes (about 984 Chinese characters in UTF-8) |

When the normal generator receives content that does not fit, it shows how many characters/bytes were supplied and suggests either shortening the content or using **Generate QR Code (Long Text)**.

## Long text workflow

1. Select text and run **QRCode: Generate QR Code (Long Text)**. The panel shows the Base64 payload and its QR code; scan it with any QR reader that outputs raw text.
2. To restore the original text inside VS Code, copy the scanned text and run **QRCode: Decode Compressed QR Code** (it reads the selection, the active editor, or the clipboard).
3. Alternatively, copy the QR code image itself to the clipboard and run **QRCode: Decode Compressed QR Code Image from Clipboard** to decode it end-to-end.

## Usage

Select a text and right-click to choose `QRCode: Generate QR Code`, then you can see the QR code in the panel. Click the image to enlarge it, or use **Copy** to copy the QR image to the clipboard.

![example](./src/assets/example.png)

Or hit `Shift+Command+P` (`Ctrl+Shift+P` on Windows/Linux) to execute the command `QRCode: Generate QR Code`.

![commands](./src/assets/image.png)

## Development

```bash
npm ci            # install dependencies
npm run compile   # bundle with webpack (out/extension.js)
npm run lint      # ESLint
npx --yes @vscode/vsce package   # build a .vsix package
```

## Contact me

If you have any questions or suggestions, please feel free to contact me.

- Email: [coderwsh@gmail.com](mailto:coderwsh@gmail.com)
- WeChat: `Cy6er_Kin9`
