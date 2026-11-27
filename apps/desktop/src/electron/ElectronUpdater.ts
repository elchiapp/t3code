import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

// @effect-diagnostics-next-line nodeBuiltinImport:off - The app's signed macOS installer must outlive Electron.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
// @effect-diagnostics-next-line nodeBuiltinImport:off - The installer is in the signed app bundle.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Resolve the bundle path before the desktop services start.
import * as NodePath from "node:path";
import * as Electron from "electron";
import { AppImageUpdater, autoUpdater } from "electron-updater";

type AutoUpdater = typeof autoUpdater;
type SpawnLog = (cmd: string, args?: Array<string>, ...rest: Array<unknown>) => Promise<boolean>;

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec "$@"';

const relaunchWithoutInheritedDescriptors = (updater: AppImageUpdater) => {
  const spawnLog = (AppImageUpdater.prototype as unknown as { spawnLog: SpawnLog }).spawnLog;
  (updater as unknown as { spawnLog: SpawnLog }).spawnLog = function (cmd, args = [], ...rest) {
    return spawnLog.call(
      this,
      "bash",
      ["-p", "-c", CLOSE_INHERITED_FDS_THEN_EXEC, cmd, cmd, ...args],
      ...rest,
    );
  };
};

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0];

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly privateChannel?: boolean;
    readonly setPrivateChannelDataDirectory?: (directory: string) => void;
    readonly installPreflight?: (
      stateDir: string,
    ) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronUpdater") {}

/** @public */
export const make = ElectronUpdater.of({
  setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function (options) {
    return Effect.suspend(() => {
      autoUpdater.setFeedURL(options);
      return Effect.void;
    });
  }),
  setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoDownload = value;
      return Effect.void;
    });
  }),
  setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoInstallOnAppQuit = value;
      return Effect.void;
    });
  }),
  setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
    return Effect.suspend(() => {
      autoUpdater.channel = channel;
      return Effect.void;
    });
  }),
  setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowPrerelease = value;
      return Effect.void;
    });
  }),
  allowDowngrade: Effect.sync(() => autoUpdater.allowDowngrade),
  setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowDowngrade = value;
      return Effect.void;
    });
  }),
  setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.fullChangelog = value;
      return Effect.void;
    });
  }),
  setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
    function (value) {
      return Effect.suspend(() => {
        autoUpdater.disableDifferentialDownload = value;
        return Effect.void;
      });
    },
  ),
  checkForUpdates: Effect.suspend(() => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => autoUpdater.checkForUpdates(),
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  downloadUpdate: Effect.suspend(() => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => autoUpdater.downloadUpdate(),
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function ({
    isSilent,
    isForceRunAfter,
  }) {
    return Effect.suspend(() => {
      const channel = autoUpdater.channel;
      if (autoUpdater instanceof AppImageUpdater) relaunchWithoutInheritedDescriptors(autoUpdater);
      return Effect.try({
        try: () => autoUpdater.quitAndInstall(isSilent, isForceRunAfter),
        catch: (cause) =>
          new ElectronUpdaterQuitAndInstallError({
            channel,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    });
  }),
  on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
    const eventTarget = autoUpdater as unknown as {
      on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
      removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
    };
    const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
    return Effect.acquireRelease(
      Effect.sync(() => {
        eventTarget.on(eventName, untypedListener);
      }),
      () =>
        Effect.sync(() => {
          eventTarget.removeListener(eventName, untypedListener);
        }),
    ).pipe(Effect.asVoid);
  }),
});

function attestedMacUpdater(): ElectronUpdater["Service"] | undefined {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Detects packaged arm64 macOS Electron bundle during ElectronUpdater layer initialization.
  if (process.platform !== "darwin" || process.arch !== "arm64" || !Electron.app.isPackaged) return;
  const app = NodePath.resolve(process.execPath, "../../..");
  const updater = NodePath.join(app, "Contents", "Helpers", "T3 Attested Updates");
  if (
    !/^\d+\.\d+\.\d+-turing\.\d+$/.test(Electron.app.getVersion()) ||
    !NodeFS.existsSync(updater) ||
    NodeFS.existsSync(NodePath.join(process.resourcesPath, "t3-attested-launch.json"))
  )
    return;

  const events = new NodeEvents.EventEmitter();
  let availableVersion: string | undefined;
  let prepared: { readonly version: string; readonly app: string } | undefined;
  let stateDir: string | undefined;

  const run = (arguments_: ReadonlyArray<string>, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      NodeChildProcess.execFile(
        updater,
        arguments_,
        { signal, timeout: 240_000 },
        (error, stdout, stderr) => {
          if (error) reject(new Error(stderr.trim() || error.message));
          else resolve(stdout.trim());
        },
      );
    });

  const installError = (cause: unknown) =>
    new ElectronUpdaterQuitAndInstallError({
      channel: "stable",
      cause,
      isSilent: true,
      isForceRunAfter: true,
    });

  const ignoreFeedSetting = Effect.fn("AttestedUpdater.ignoreFeedSetting")(() => Effect.void);

  return ElectronUpdater.of({
    privateChannel: true,
    setPrivateChannelDataDirectory: (directory) => {
      stateDir = directory;
    },
    setFeedURL: ignoreFeedSetting,
    setAutoDownload: ignoreFeedSetting,
    setAutoInstallOnAppQuit: ignoreFeedSetting,
    setChannel: ignoreFeedSetting,
    setAllowPrerelease: ignoreFeedSetting,
    allowDowngrade: Effect.succeed(false),
    setAllowDowngrade: ignoreFeedSetting,
    setFullChangelog: ignoreFeedSetting,
    setDisableDifferentialDownload: ignoreFeedSetting,
    checkForUpdates: Effect.tryPromise({
      try: async (signal) => {
        events.emit("checking-for-update");
        const args = stateDir ? ["check", app, stateDir] : ["check", app];
        availableVersion = (await run(args, signal)) || undefined;
        if (availableVersion) events.emit("update-available", { version: availableVersion });
        else events.emit("update-not-available");
      },
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel: "stable", cause }),
    }),
    downloadUpdate: Effect.tryPromise({
      try: async (signal) => {
        const version = availableVersion;
        if (!version) throw new Error("No T3 Attested release is available");
        if (prepared?.version !== version) {
          const candidate = await run(["prepare", app, version], signal);
          prepared = { version, app: candidate };
        }
        events.emit("update-downloaded", { version });
      },
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel: "stable", cause }),
    }),
    installPreflight: Effect.fn("AttestedUpdater.installPreflight")((directory: string) =>
      Effect.tryPromise({
        try: async (signal) => {
          await run(["idle", app, directory], signal);
        },
        catch: installError,
      }),
    ),
    quitAndInstall: Effect.fn("AttestedUpdater.quitAndInstall")(() =>
      Effect.tryPromise({
        try: (signal) =>
          new Promise<void>((resolve, reject) => {
            if (!prepared || !stateDir) {
              reject(new Error("The T3 Attested update is not ready to install"));
              return;
            }
            const child = NodeChildProcess.spawn(
              updater,
              ["install", app, prepared.app, stateDir, prepared.version, String(process.pid)],
              {
                detached: true,
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            const cancel = () => {
              child.kill();
            };
            signal.addEventListener("abort", cancel, { once: true });
            let response = "";
            let detail = "";
            child.stderr.on("data", (chunk: Buffer) => {
              detail += chunk.toString();
            });
            child.stdout.on("data", (chunk: Buffer) => {
              response += chunk.toString();
              if (response.trim() !== "ready") return;
              signal.removeEventListener("abort", cancel);
              child.stdout.destroy();
              child.stderr.destroy();
              child.unref();
              Electron.app.quit();
              resolve();
            });
            child.once("error", (error) => {
              signal.removeEventListener("abort", cancel);
              reject(error);
            });
            child.once("close", (code) => {
              signal.removeEventListener("abort", cancel);
              reject(new Error(detail.trim() || `Installer exited with code ${code}`));
            });
          }),
        catch: installError,
      }),
    ),
    on: Effect.fn("AttestedUpdater.on")(
      <Args extends ReadonlyArray<unknown>>(
        event: string,
        listener: (...arguments_: Args) => void,
      ) => {
        const callback = listener as unknown as (...arguments_: unknown[]) => void;
        return Effect.acquireRelease(
          Effect.sync(() => {
            events.on(event, callback);
          }),
          () =>
            Effect.sync(() => {
              events.off(event, callback);
            }),
        );
      },
    ),
  });
}

export const layer = Layer.sync(ElectronUpdater, () => attestedMacUpdater() ?? make);
