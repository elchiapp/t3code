import { msg } from "gt-react-native";
import { mSource as resolveAttestationCopy } from "gt-react-native";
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
          msg`${status.message}\n\nEnvironment: ${origin}\n\nSend anyway? Your approval applies only to this conversation until you close the app.`,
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
