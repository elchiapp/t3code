import { msg } from "gt-react-native";
import { m as resolveAttestationCopy } from "../../i18n/messages";
import { Alert } from "react-native";
import { clientAttestation } from "@t3tools/client-runtime/attestation";

clientAttestation.setOverrideConfirmation(
  ({ origin, status }) =>
    new Promise<boolean>((resolve) => {
      Alert.alert(
        status.checks.inference?.state === "not_offered"
          ? resolveAttestationCopy(msg("No inference TEE attestation"))
          : resolveAttestationCopy(msg("Verification did not pass")),
        resolveAttestationCopy(
          msg(
            "{value1}\n\nEnvironment: {value2}\n\nSend anyway? Your approval applies only to this conversation until you close the app.",
            { value1: status.message, value2: origin },
          ),
        ),
        [
          {
            text: resolveAttestationCopy(msg("Cancel")),
            style: "cancel",
            onPress: () => resolve(false),
          },
          { text: resolveAttestationCopy(msg("Send anyway")), onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    }),
);
