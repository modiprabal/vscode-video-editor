const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");
const {
  ensureCacheDir,
  resetFfmpegCache,
  prepareMediaSession,
  ensurePlayablePreview,
  exportWithFfmpeg,
} = require("./mediaEngine");

const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".m4v",
  ".webm",
  ".mkv",
  ".avi",
  ".ogv",
]);

const EXT_BY_FORMAT = {
  mp4: ".mp4",
  github: ".mp4",
  webm: ".webm",
  gif: ".gif",
  png: ".png",
};

function getFileName(uri) {
  return path.posix.basename(uri.path) || path.basename(uri.fsPath);
}

function getNonce() {
  return crypto.randomBytes(16).toString("hex");
}

function sanitizeFileName(rawName, fallbackName) {
  const base = path.basename((rawName || "").trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
  return base || fallbackName;
}

function execFileAsync(cmd, args, stdinBuffer) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, (err) => {
      if (err) reject(err);
      else resolve();
    });
    if (stdinBuffer && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdinBuffer);
    }
  });
}

async function copyPngBufferToClipboard(buffer) {
  const tempPath = path.join(
    os.tmpdir(),
    `quick-video-editor-${crypto.randomBytes(8).toString("hex")}.png`
  );
  await fs.promises.writeFile(tempPath, buffer);
  try {
    if (process.platform === "darwin") {
      const escaped = tempPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const script = `set the clipboard to (read (POSIX file "${escaped}") as «class PNGf»)`;
      await execFileAsync("osascript", ["-e", script]);
      return;
    }
    if (process.platform === "win32") {
      const escaped = tempPath.replace(/'/g, "''");
      const psScript = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile('${escaped}'); try { [System.Windows.Forms.Clipboard]::SetImage($img) } finally { $img.Dispose() }`;
      await execFileAsync("powershell", ["-NoProfile", "-STA", "-Command", psScript]);
      return;
    }
    try {
      await execFileAsync("xclip", ["-selection", "clipboard", "-t", "image/png", "-i", tempPath]);
    } catch {
      await execFileAsync("wl-copy", ["--type", "image/png"], buffer);
    }
  } finally {
    await fs.promises.unlink(tempPath).catch(() => {});
  }
}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration("quickVideoEditor");
  return {
    ffmpegPath: cfg.get("ffmpegPath", ""),
    cropPresets: cfg.get("cropPresets", []),
    githubTargetSizeMB: cfg.get("githubTargetSizeMB", 9.5),
    gifFps: cfg.get("gifFps", 12),
    gifMaxWidth: cfg.get("gifMaxWidth", 640),
    confirmOverwrite: cfg.get("confirmOverwrite", true),
  };
}

async function fileExists(uri) {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function findUniqueUri(dirUri, fileName) {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = vscode.Uri.joinPath(dirUri, fileName);
  let counter = 2;
  while (await fileExists(candidate)) {
    candidate = vscode.Uri.joinPath(dirUri, `${stem}_${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

function buildWebviewHtml(webview, extensionUri) {
  const mediaRoot = vscode.Uri.joinPath(extensionUri, "media");
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "editor.css"));
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "editor.bundle.js"));
  const htmlPath = path.join(extensionUri.fsPath, "media", "editor.html");
  const nonce = getNonce();

  let html = fs.readFileSync(htmlPath, "utf8");
  html = html
    .replace(/\{\{cspSource\}\}/g, webview.cspSource)
    .replace(/\{\{nonce\}\}/g, nonce)
    .replace(/\{\{cssUri\}\}/g, cssUri.toString())
    .replace(/\{\{jsUri\}\}/g, jsUri.toString());
  return html;
}

/**
 * Ensures we have a local filesystem path for the video (supports Remote/Virtual workspaces by staging to cacheDir).
 */
async function materializeLocalVideoPath(uri, cacheDir) {
  if (uri.scheme === "file") {
    return { localPath: uri.fsPath, isStaged: false };
  }
  const bytes = await vscode.workspace.fs.readFile(uri);
  const ext = path.extname(getFileName(uri)) || ".mp4";
  const hash = crypto.createHash("sha1").update(uri.toString()).digest("hex").slice(0, 12);
  const stagedPath = path.join(cacheDir, `staged_${hash}${ext}`);
  await fs.promises.writeFile(stagedPath, Buffer.from(bytes));
  return { localPath: stagedPath, isStaged: true };
}

function computeResourceRoots(extensionUri, videoUri, cacheDirPath) {
  const roots = [
    vscode.Uri.joinPath(extensionUri, "media"),
    vscode.Uri.file(cacheDirPath),
  ];
  try {
    const realCache = fs.realpathSync(cacheDirPath);
    if (realCache !== cacheDirPath) {
      roots.push(vscode.Uri.file(realCache));
    }
  } catch {
    // Ignore if realpath fails
  }
  if (videoUri.scheme === "file") {
    roots.push(vscode.Uri.joinPath(videoUri, ".."));
  }
  return roots;
}

function attachVideoEditorWebview(webview, extensionUri, initialUri, options = {}) {
  const cacheDirSync = path.join(os.tmpdir(), "quick-video-editor-cache");
  fs.mkdirSync(cacheDirSync, { recursive: true });

  let currentUri = initialUri;
  let lastSession = null;
  let currentLocalPath = null;

  const refreshWebviewOptions = () => {
    webview.options = {
      enableScripts: true,
      localResourceRoots: computeResourceRoots(extensionUri, currentUri, cacheDirSync),
    };
  };

  refreshWebviewOptions();
  webview.html = buildWebviewHtml(webview, extensionUri);

  const loadAndSendMedia = async () => {
    try {
      refreshWebviewOptions();
      const cacheDir = await ensureCacheDir();
      const config = getConfig();
      const fileName = getFileName(currentUri);
      const ext = path.extname(fileName).toLowerCase();
      const stem = ext ? fileName.slice(0, -ext.length) : fileName;

      await webview.postMessage({
        type: "loading",
        fileName,
        message: "Preparing video & decoding audio track...",
      });

      const { localPath } = await materializeLocalVideoPath(currentUri, cacheDir);
      currentLocalPath = localPath;
      const stat = await fs.promises.stat(localPath);

      const session = await prepareMediaSession(localPath, {
        customFfmpegPath: config.ffmpegPath,
        onAudioProgress: (pct) => {
          webview.postMessage({
            type: "loadingProgress",
            percent: pct,
            message: `Decoding AAC audio via WebAssembly (${pct}%)...`,
          });
        },
      });
      lastSession = session;

      const playableVideoFsPath = session.previewVideoPath || localPath;
      const videoWebviewUri = webview
        .asWebviewUri(vscode.Uri.file(playableVideoFsPath))
        .toString();
      const audioWebviewUri = session.externalAudioPath
        ? webview.asWebviewUri(vscode.Uri.file(session.externalAudioPath)).toString()
        : null;

      await webview.postMessage({
        type: "init",
        initialEditMode: Boolean(options.initialEditMode),
        fileName,
        stem,
        ext,
        fileSizeBytes: stat.size,
        videoUrl: videoWebviewUri,
        audioUrl: audioWebviewUri,
        usingPreviewTranscode: Boolean(session.previewVideoPath),
        ffmpegAvailable: session.ffmpegAvailable,
        audioEngineUsed: session.audioEngineUsed,
        durationSec: session.durationSec,
        videoInfo: session.videoInfo,
        audioInfo: session.audioInfo,
        codecSummary: session.codecSummary,
        hasAudio: session.hasAudio,
        isAac: session.isAac,
        waveform: session.waveform,
        audioWarning: session.audioWarning,
        config: {
          cropPresets: config.cropPresets,
          githubTargetSizeMB: config.githubTargetSizeMB,
          gifFps: config.gifFps,
          gifMaxWidth: config.gifMaxWidth,
        },
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await webview.postMessage({
        type: "initError",
        message: `Failed to load video: ${errMsg}`,
      });
      vscode.window.showErrorMessage(`Quick Video Player & Editor: ${errMsg}`);
    }
  };

  const resolveOutputTarget = async (mode, formatKey, requestedFileName) => {
    const origName = getFileName(currentUri);
    const origExt = path.extname(origName).toLowerCase();
    const targetExt = EXT_BY_FORMAT[formatKey] || ".mp4";
    const dirUri = vscode.Uri.joinPath(currentUri, "..");

    if (mode === "overwrite") {
      if (targetExt !== origExt) {
        throw new Error(
          `Cannot overwrite "${origName}" (${origExt}) with ${targetExt.toUpperCase()} output. Choose Save as New instead.`
        );
      }
      const { confirmOverwrite } = getConfig();
      if (confirmOverwrite) {
        const choice = await vscode.window.showWarningMessage(
          `Overwrite "${origName}" with the edited video?`,
          { modal: true },
          "Overwrite"
        );
        if (choice !== "Overwrite") {
          return { cancelled: true };
        }
      }
      return { targetUri: currentUri, isOverwrite: true };
    }

    const stem = origExt ? origName.slice(0, -origExt.length) : origName;
    const fallback = `${stem}_edited${targetExt}`;
    let cleanName = sanitizeFileName(requestedFileName, fallback);
    if (!path.extname(cleanName)) {
      cleanName += targetExt;
    } else if (path.extname(cleanName).toLowerCase() !== targetExt) {
      cleanName = cleanName.slice(0, -path.extname(cleanName).length) + targetExt;
    }

    let targetUri = vscode.Uri.joinPath(dirUri, cleanName);
    if (await fileExists(targetUri)) {
      targetUri = await findUniqueUri(dirUri, cleanName);
    }
    return { targetUri, isOverwrite: false };
  };

  const notifySavedFile = async (targetUri, isOverwrite, label = "video") => {
    const savedName = getFileName(targetUri);
    const stat = await vscode.workspace.fs.stat(targetUri);
    const sizeMB = (stat.size / (1024 * 1024)).toFixed(2);

    await webview.postMessage({
      type: "exportResult",
      ok: true,
      mode: isOverwrite ? "overwrite" : "new",
      fileName: savedName,
      sizeBytes: stat.size,
      message: `${isOverwrite ? "Overwrote" : "Saved"} ${savedName} (${sizeMB} MB)`,
    });

    if (isOverwrite) {
      vscode.window.showInformationMessage(`Overwrote ${savedName} (${sizeMB} MB)`);
      await loadAndSendMedia();
      return;
    }

    const ext = path.extname(savedName).toLowerCase();
    const actions = VIDEO_EXTENSIONS.has(ext)
      ? ["Open File", "Edit New Video"]
      : ["Open File"];
    const action = await vscode.window.showInformationMessage(
      `Saved ${label}: ${savedName} (${sizeMB} MB)`,
      ...actions
    );
    if (action === "Open File") {
      await vscode.commands.executeCommand("vscode.open", targetUri);
    } else if (action === "Edit New Video") {
      if (options.isCustomEditor) {
        await vscode.commands.executeCommand(
          "vscode.openWith",
          targetUri,
          "quickVideoEditor.editor"
        );
      } else {
        const prevUri = currentUri;
        currentUri = targetUri;
        if (typeof options.onUriChanged === "function") {
          options.onUriChanged(prevUri, targetUri);
        }
        await loadAndSendMedia();
      }
    }
  };

  const messageDisposable = webview.onDidReceiveMessage(async (msg) => {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "ready" || msg.type === "reload") {
      await loadAndSendMedia();
      return;
    }

    if (msg.type === "requestPreviewTranscode") {
      if (!lastSession || !lastSession.ffmpegBin || !currentLocalPath) {
        await webview.postMessage({
          type: "previewTranscodeFailed",
          message:
            "This video codec is not natively supported by VS Code's Chromium engine. Install FFmpeg to enable automatic video transcoding.",
        });
        return;
      }
      await webview.postMessage({
        type: "loading",
        fileName: getFileName(currentUri),
        message: "Transcoding unsupported video codec for preview via FFmpeg...",
      });
      const previewRes = await ensurePlayablePreview(
        currentLocalPath,
        lastSession.hash,
        lastSession.cacheDir,
        lastSession.ffmpegBin
      );
      if (previewRes && previewRes.path) {
        const previewUrl = webview.asWebviewUri(vscode.Uri.file(previewRes.path)).toString();
        const keepExternalAudio = !previewRes.hasEmbeddedAudio && Boolean(lastSession.externalAudioPath);
        await webview.postMessage({
          type: "previewTranscodeReady",
          videoUrl: previewUrl,
          keepExternalAudio,
        });
      } else {
        await webview.postMessage({
          type: "previewTranscodeFailed",
          message: "Failed to transcode video preview with FFmpeg.",
        });
      }
      return;
    }

    if (msg.type === "copyFrame") {
      const { base64, width, height } = msg;
      if (typeof base64 !== "string" || !base64.length) {
        await webview.postMessage({
          type: "toast",
          ok: false,
          message: "No frame data received to copy.",
        });
        return;
      }
      try {
        const buffer = Buffer.from(base64, "base64");
        await copyPngBufferToClipboard(buffer);
        const dims = width && height ? `${width} × ${height} ` : "";
        await webview.postMessage({
          type: "toast",
          ok: true,
          message: `Copied ${dims}frame PNG to clipboard`,
        });
      } catch (err) {
        await webview.postMessage({
          type: "toast",
          ok: false,
          message: `Clipboard copy failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return;
    }

    if (msg.type === "saveBytes") {
      // Used for Frame PNG saves AND zero-setup WebCodecs/gifenc exports from the webview
      const { mode = "new", formatKey = "png", fileName, base64, label = "file" } = msg;
      if (typeof base64 !== "string" || !base64.length) {
        await webview.postMessage({
          type: "exportResult",
          ok: false,
          message: "No output bytes received.",
        });
        return;
      }
      try {
        const resolved = await resolveOutputTarget(mode, formatKey, fileName);
        if (resolved.cancelled) {
          await webview.postMessage({
            type: "exportResult",
            ok: false,
            cancelled: true,
            message: "Overwrite cancelled.",
          });
          return;
        }
        const buffer = Buffer.from(base64, "base64");
        await vscode.workspace.fs.writeFile(resolved.targetUri, buffer);
        await notifySavedFile(resolved.targetUri, resolved.isOverwrite, label);
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        await webview.postMessage({
          type: "exportResult",
          ok: false,
          message: errText,
        });
        vscode.window.showErrorMessage(`Quick Video Player & Editor: ${errText}`);
      }
      return;
    }

    if (msg.type === "exportFfmpeg") {
      if (!lastSession || !lastSession.ffmpegBin || !currentLocalPath) {
        // Tell webview to run its built-in WebCodecs / gifenc fallback automatically
        await webview.postMessage({
          type: "fallbackToWebExport",
          job: msg.job,
        });
        return;
      }

      const job = msg.job || {};
      try {
        const resolved = await resolveOutputTarget(
          job.mode || "new",
          job.preset || "mp4",
          job.fileName
        );
        if (resolved.cancelled) {
          await webview.postMessage({
            type: "exportResult",
            ok: false,
            cancelled: true,
            message: "Overwrite cancelled.",
          });
          return;
        }

        const config = getConfig();
        const cacheDir = await ensureCacheDir();
        const targetExt = EXT_BY_FORMAT[job.preset] || ".mp4";
        const tempOut = path.join(
          cacheDir,
          `export_${crypto.randomBytes(6).toString("hex")}${targetExt}`
        );

        try {
          await exportWithFfmpeg(
            {
              ffmpegBin: lastSession.ffmpegBin,
              inputPath: currentLocalPath,
              outputPath: tempOut,
              preset: job.preset || "mp4",
              trimStart: job.trimStart,
              trimEnd: job.trimEnd,
              sourceDuration: job.sourceDuration,
              crop: job.crop,
              sourceWidth: job.sourceWidth,
              sourceHeight: job.sourceHeight,
              muteAudio: Boolean(job.muteAudio),
              githubTargetMB: config.githubTargetSizeMB,
              gifFps: config.gifFps,
              gifMaxWidth: config.gifMaxWidth,
            },
            (pct) => {
              webview.postMessage({
                type: "exportProgress",
                percent: pct,
                message: `Exporting with FFmpeg (${pct}%)...`,
              });
            }
          );

          const outBytes = await fs.promises.readFile(tempOut);
          await vscode.workspace.fs.writeFile(resolved.targetUri, outBytes);
        } finally {
          await fs.promises.unlink(tempOut).catch(() => {});
        }

        await notifySavedFile(
          resolved.targetUri,
          resolved.isOverwrite,
          job.preset === "gif" ? "animated GIF" : "edited video"
        );
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        await webview.postMessage({
          type: "exportResult",
          ok: false,
          message: `Export failed: ${errText}`,
        });
        vscode.window.showErrorMessage(`Quick Video Player & Editor: ${errText}`);
      }
    }
  });

  const configDisposable = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("quickVideoEditor")) {
      if (e.affectsConfiguration("quickVideoEditor.ffmpegPath")) {
        resetFfmpegCache();
      }
      const config = getConfig();
      webview.postMessage({
        type: "configUpdated",
        config: {
          cropPresets: config.cropPresets,
          githubTargetSizeMB: config.githubTargetSizeMB,
          gifFps: config.gifFps,
          gifMaxWidth: config.gifMaxWidth,
        },
      });
    }
  });

  return vscode.Disposable.from(messageDisposable, configDisposable);
}

class VideoEditorCustomProvider {
  constructor(context) {
    this.context = context;
  }

  openCustomDocument(uri) {
    return { uri, dispose: () => {} };
  }

  resolveCustomEditor(document, webviewPanel) {
    const sub = attachVideoEditorWebview(
      webviewPanel.webview,
      this.context.extensionUri,
      document.uri,
      { isCustomEditor: true }
    );
    webviewPanel.onDidDispose(() => sub.dispose());
  }
}

async function resolveTargetVideoUri(uriArg) {
  if (uriArg instanceof vscode.Uri) {
    return uriArg;
  }

  const activeTab = vscode.window.tabGroups.activeTabGroup?.activeTab;
  const tabInput = activeTab?.input;
  if (tabInput && tabInput.uri instanceof vscode.Uri) {
    const ext = path.extname(getFileName(tabInput.uri)).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext)) {
      return tabInput.uri;
    }
  }

  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Open in Quick Video Player & Editor",
    filters: {
      Videos: ["mp4", "mov", "m4v", "webm", "mkv", "avi", "ogv"],
    },
  });
  return picked && picked.length > 0 ? picked[0] : undefined;
}

function activate(context) {
  const openPanels = new Map();

  const openCommand = vscode.commands.registerCommand(
    "quickVideoEditor.openEditor",
    async (uriArg) => {
      const targetUri = await resolveTargetVideoUri(uriArg);
      if (!targetUri) return;

      let currentKey = targetUri.toString();
      const existing = openPanels.get(currentKey);
      if (existing) {
        existing.reveal(vscode.ViewColumn.Active);
        return;
      }

      const cacheDirSync = path.join(os.tmpdir(), "quick-video-editor-cache");
      fs.mkdirSync(cacheDirSync, { recursive: true });

      const panel = vscode.window.createWebviewPanel(
        "quickVideoEditor.panel",
        `Video: ${getFileName(targetUri)}`,
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: computeResourceRoots(
            context.extensionUri,
            targetUri,
            cacheDirSync
          ),
        }
      );

      openPanels.set(currentKey, panel);
      const sub = attachVideoEditorWebview(
        panel.webview,
        context.extensionUri,
        targetUri,
        {
          onUriChanged: (prevUri, nextUri) => {
            const prevKey = prevUri.toString();
            const nextKey = nextUri.toString();
            if (openPanels.get(prevKey) === panel) {
              openPanels.delete(prevKey);
            }
            currentKey = nextKey;
            openPanels.set(nextKey, panel);
            panel.title = `Video: ${getFileName(nextUri)}`;
          },
        }
      );

      panel.onDidDispose(() => {
        sub.dispose();
        if (openPanels.get(currentKey) === panel) {
          openPanels.delete(currentKey);
        }
      });
    }
  );

  const customEditor = vscode.window.registerCustomEditorProvider(
    "quickVideoEditor.editor",
    new VideoEditorCustomProvider(context),
    {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }
  );

  context.subscriptions.push(openCommand, customEditor);
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
