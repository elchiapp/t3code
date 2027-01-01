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

  it("reviews and approves pending VM firmware and inference updates directly from Settings", async () => {
    const decided: Array<{ reviewId: string; action: string }> = [];
    let firmwareApproved = false;
    let inferenceApproved = false;
    let reviewCalls = 0;

    const unregister = registerDeviceVersionOperations({
      defaultReviewOrigin: "https://vm.example:8446",
      review: async () => {
        reviewCalls += 1;
        return [
          {
            id: firmwareApproved ? "fw-2" : "fw-1",
            origin: "https://vm.example:8446",
            component: "vm-firmware",
            targetOrigin: "https://vm.example:8447",
            binding: "a".repeat(64),
            vendor: "Google",
            title: "VM boot firmware (UEFI)",
            version: "1001116247",
            fingerprint: "d".repeat(96),
            previousVersion: null,
            previousFingerprint: null,
            eligible: true,
            approvalState: firmwareApproved ? "approved" : "required",
            explanation: "Firmware evidence checks passed.",
            changes: [],
            links: [],
            sourceAvailability: "Source identified.",
            expiresAt: 4_102_444_800_000,
          },
          {
            id: inferenceApproved ? "inf-2" : "inf-1",
            origin: "https://vm.example:8446",
            component: "inference-release",
            targetOrigin: "https://inference.example",
            binding: "tinfoilsh/confidential-model-router",
            vendor: "Tinfoil",
            title: "Inference software release",
            version: "v0.0.200",
            fingerprint: "b".repeat(64),
            previousVersion: "v0.0.193",
            previousFingerprint: "c".repeat(64),
            eligible: true,
            approvalState: inferenceApproved ? "approved" : "required",
            explanation: "Inference evidence checks passed.",
            changes: [],
            links: [],
            sourceAvailability: "Source identified.",
            expiresAt: 4_102_444_800_000,
          },
        ];
      },
      decide: async (decision) => {
        if (decision.action === "approve") {
          decided.push(decision);
          if (decision.reviewId === "fw-1") firmwareApproved = true;
          if (decision.reviewId === "inf-1") inferenceApproved = true;
          return "approved";
        }
        return "cancelled";
      },
    });

    try {
      await using screen = await render(<AttestationSettings />);
      await expect.element(screen.getByText("Approved versions")).toBeVisible();
      await expect.element(screen.getByText("Private server")).toBeVisible();
      await expect.element(screen.getByText("Tinfoil")).toBeVisible();

      await screen.getByRole("button", { name: "Approve update" }).first().click();
      await expect.poll(() => decided).toEqual([{ reviewId: "fw-1", action: "approve" }]);

      await screen.getByRole("button", { name: "Approve update" }).click();
      await expect
        .poll(() => decided)
        .toEqual([
          { reviewId: "fw-1", action: "approve" },
          { reviewId: "inf-1", action: "approve" },
        ]);
      await expect
        .element(screen.getByRole("button", { name: "Approve update" }))
        .not.toBeInTheDocument();

      const beforeRecheck = reviewCalls;
      await screen.getByRole("button", { name: "Check again" }).click();
      await expect.poll(() => reviewCalls).toBeGreaterThan(beforeRecheck);
    } finally {
      unregister();
    }
  });
});
