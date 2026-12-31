import type { DeviceSharingRequest, DeviceSharingStatus } from "@t3tools/contracts/attestation";
import { registerDeviceVersionOperations } from "@t3tools/client-runtime/attestation";
import { describe, expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { AttestationSettings } from "./AttestationSettings";

describe("AttestationSettings", () => {
  it("pairs, trusts, displays, and unpairs devices from Settings", async () => {
    let status: DeviceSharingStatus = {
      pairing: false,
      online: true,
      peers: [],
      offers: [],
    };
    const deviceSharing = async (command: DeviceSharingRequest): Promise<DeviceSharingStatus> => {
      if (command.action === "start") {
        status = {
          ...status,
          pairing: true,
          offers: [
            {
              id: "123456abcdef",
              label: "iPhone",
              code: "ABCD EFGH IJKL MNOP QRST UVWX 1234 5678",
              ready: false,
            },
          ],
        };
      } else if (command.action === "trust") {
        status = {
          pairing: false,
          online: true,
          offers: [],
          peers: [{ id: command.id, label: "iPhone", code: "", ready: true }],
        };
      } else if (command.action === "unpair") {
        status = {
          pairing: false,
          online: true,
          offers: [],
          peers: status.peers.filter((peer) => peer.id !== command.id),
        };
      } else if (command.action === "stop") {
        status = { ...status, pairing: false, offers: [] };
      }
      return status;
    };

    const unregister = registerDeviceVersionOperations({
      review: async () => [],
      decide: async () => "cancelled",
      deviceSharing,
    });

    try {
      await using screen = await render(<AttestationSettings />);
      await expect.element(screen.getByText("No paired devices yet.")).toBeVisible();

      await screen.getByRole("button", { name: "Pair devices" }).click();
      await expect.element(screen.getByRole("button", { name: "Stop pairing" })).toBeVisible();
      await expect.element(screen.getByText(/ABCD EFGH IJKL MNOP/)).toBeVisible();

      await screen.getByRole("button", { name: "Codes match · Trust device" }).click();
      await expect.element(screen.getByText(/iPhone · 123456/)).toBeVisible();
      await expect.element(screen.getByText("Ready")).toBeVisible();

      await screen.getByRole("button", { name: "Unpair" }).click();
      await screen.getByRole("button", { name: "Unpair here" }).click();
      await expect.element(screen.getByText("No paired devices yet.")).toBeVisible();
    } finally {
      unregister();
    }
  });

  it("explains when the verification policy changed and keeps Pair devices available to re-pair", async () => {
    let status: DeviceSharingStatus = {
      pairing: false,
      online: false,
      peers: [],
      offers: [],
      policyChanged: true,
    };
    const deviceSharing = async (command: DeviceSharingRequest): Promise<DeviceSharingStatus> => {
      if (command.action === "start") {
        status = {
          pairing: true,
          online: true,
          peers: [],
          offers: [
            {
              id: "abcdef123456",
              label: "MacBook Air",
              code: "1111 2222 3333 4444 5555 6666 7777 8888",
              ready: false,
            },
          ],
          policyChanged: true,
        };
      } else if (command.action === "trust") {
        status = {
          pairing: false,
          online: true,
          offers: [],
          peers: [{ id: command.id, label: "MacBook Air", code: "", ready: true }],
        };
      }
      return status;
    };

    const unregister = registerDeviceVersionOperations({
      review: async () => [],
      decide: async () => "cancelled",
      deviceSharing,
    });

    try {
      await using screen = await render(<AttestationSettings />);
      await expect
        .element(
          screen.getByText(
            "Verification policy changed. Pair your devices again to resume automatic approval sync.",
          ),
        )
        .toBeVisible();
      await screen.getByRole("button", { name: "Pair devices" }).click();
      await expect.element(screen.getByText(/1111 2222 3333 4444/)).toBeVisible();
      await screen.getByRole("button", { name: "Codes match · Trust device" }).click();
      await expect.element(screen.getByText(/MacBook Air · abcdef/)).toBeVisible();
      await expect.element(screen.getByText("Ready")).toBeVisible();
    } finally {
      unregister();
    }
  });
});
