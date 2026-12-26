import { useAtomValue } from "@effect/atom-react";
import { readRecoveryMessage, recoveryHtml } from "@t3tools/client-runtime/state/recoveryReader";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Modal, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

const source = { html: recoveryHtml };
export function RestoreConversation({
  environmentId,
  projectId,
  destination,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly destination: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const reader = useRef<WebView<object>>(null);
  const canImport = useAtomValue(threadHandoffEnvironment.restore.permissionAtom(environmentId));
  const restore = useAtomCommand(threadHandoffEnvironment.restore, { reportFailure: false });
  const openThread = useOpenLinkedThread();
  const receive = async (raw: string) => {
    if (!canImport || pending || !open) return;
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    const input = readRecoveryMessage(payload, projectId);
    const retry = () =>
      reader.current?.injectJavaScript('document.getElementById("restore").disabled=false;true;');
    if (!input) {
      setError(gt`This conversation cannot be imported. The original backup is unchanged.`);
      retry();
      return;
    }
    setPending(true);
    setError("");
    const result = await restore({ environmentId, input });
    setPending(false);
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? cause.message
          : gt`Restore failed. Check that this server supports recovery.`,
      );
      retry();
      return;
    }
    setOpen(false);
    openThread({ environmentId, threadId: result.value.threadId });
  };
  return (
    <>
      <Button
        label={gt`Restore conversation`}
        size="compact"
        disabled={!canImport}
        onPress={() => {
          setError("");
          setOpen(true);
        }}
      />
      <Modal
        visible={open}
        animationType="slide"
        onRequestClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <SafeAreaView style={{ flex: 1 }} className="bg-screen">
          <View className="flex-row items-center justify-between gap-2 p-3">
            <AppText numberOfLines={2} className="flex-1 text-foreground">
              {gt`Destination`} · {destination}
            </AppText>
            <Button
              size="compact"
              label={gt`Close`}
              disabled={pending}
              onPress={() => setOpen(false)}
            />
          </View>
          {error ? <AppText className="px-4 text-foreground">{error}</AppText> : null}
          {pending ? <AppText className="px-4 text-foreground">{gt`Restoring…`}</AppText> : null}
          {open ? (
            <WebView<object>
              source={source}
              ref={reader}
              incognito
              originWhitelist={["*"]}
              allowFileAccess={false}
              javaScriptCanOpenWindowsAutomatically={false}
              onShouldStartLoadWithRequest={(req) =>
                req.url === "about:blank" || req.url.startsWith("data:text/html")
              }
              onMessage={(event) => void receive(event.nativeEvent.data)}
            />
          ) : null}
        </SafeAreaView>
      </Modal>
    </>
  );
}
