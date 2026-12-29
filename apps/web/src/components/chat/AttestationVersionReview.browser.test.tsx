import type { AttestationVersionReview as Review } from "@t3tools/contracts/attestation";
import {
  clientAttestation,
  registerDeviceVersionOperations,
} from "@t3tools/client-runtime/attestation";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { AttestationVersionReview } from "./AttestationVersionReview";

const origin = "https://vm.example:8446";
const review = (id: string, component: Review["component"]): Review => ({
  id,
  origin,
  component,
  targetOrigin: component === "inference-release" ? "https://inference.example" : origin,
  binding:
    component === "inference-release" ? "tinfoilsh/confidential-model-router" : "a".repeat(64),
  vendor: component === "inference-release" ? "Tinfoil" : "Google",
  title: component === "inference-release" ? "Inference software release" : "VM boot firmware",
  version: component === "inference-release" ? "v0.0.177" : "972529506",
  fingerprint: "b".repeat(64),
  previousVersion: component === "inference-release" ? "v0.0.175" : "972529506",
  previousFingerprint: "c".repeat(64),
  eligible: true,
  approvalState: component === "inference-release" ? "required" : "approved",
  explanation: "Evidence checks passed.",
  changes: [],
  links: [],
  sourceAvailability: "Source identified.",
  expiresAt: 4_102_444_800_000, // 2100-01-01: never inside the refresh window.
});

// The Pro, 2026-11-16: Touch ID fell back to the password dialog, the returning focus closed the
// popover, and unmounting the review cancelled the approval the user had just authenticated.
it("keeps an authenticated approval when the review closes while the password prompt is open", async () => {
  const cancelled: string[] = [];
  let finishAuthentication: () => void = () => {};
  const outcome: { value?: string } = {};
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      review("firmware-1", "vm-firmware"),
      review("tinfoil-1", "inference-release"),
    ],
    decide: ({ reviewId, action }) => {
      if (action === "cancel") {
        cancelled.push(reviewId);
        return Promise.resolve("cancelled");
      }
      return new Promise((resolve) => {
        finishAuthentication = () => {
          const value = cancelled.includes(reviewId) ? "cancelled" : "approved";
          outcome.value = value;
          resolve(value);
        };
      });
    },
  });
  try {
    const screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await screen.getByRole("button", { name: "Approve update" }).click();
    // Focus returns from the system dialog and the popover closes the review.
    await screen.unmount();
    finishAuthentication();
    await expect.poll(() => outcome.value).toBe("approved");
    expect(cancelled).not.toContain("tinfoil-1");
    // Reviews nobody is deciding are still released.
    expect(cancelled).toContain("firmware-1");
  } finally {
    unregister();
  }
});

it("surfaces the failure explanation inline and offers retry instead of a disabled approve button when ineligible", async () => {
  const explanation =
    "Fresh evidence did not pass: Code measurement mismatch: The SNP measurement from the enclave does not match the expected measurement from the signed release";
  let checks = 0;
  const unregister = registerDeviceVersionOperations({
    review: async () => {
      checks++;
      return [
        {
          ...review(`tinfoil-${checks}`, "inference-release"),
          version: "Unavailable",
          fingerprint: "",
          previousVersion: null,
          previousFingerprint: null,
          eligible: false,
          approvalState: "rejected",
          explanation,
        },
      ];
    },
    decide: async () => "cancelled",
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await expect.element(screen.getByText(explanation, { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Approve update" }))
      .not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Try again" });
    await expect.element(retry).toBeEnabled();
    await retry.click();
    await expect.poll(() => checks).toBe(2);
    // Expanding Update details does not duplicate the inline failure explanation.
    await screen.getByText("Update details", { exact: true }).click();
    await expect.element(screen.getByText(explanation, { exact: true })).toBeVisible();
  } finally {
    unregister();
  }
});

it("reloads an open review automatically when a paired approval lands via versionsChanged", async () => {
  let approved = false;
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      approved
        ? {
            ...review("tinfoil-2", "inference-release"),
            version: "v0.0.193",
            approvalState: "approved",
          }
        : {
            ...review("tinfoil-1", "inference-release"),
            version: "Unavailable",
            fingerprint: "",
            previousVersion: null,
            previousFingerprint: null,
            eligible: false,
            approvalState: "rejected",
            explanation: "Fresh evidence did not pass: Code measurement mismatch",
          },
    ],
    decide: async () => "cancelled",
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await expect
      .element(screen.getByText("Fresh evidence did not pass: Code measurement mismatch"))
      .toBeVisible();

    approved = true;
    clientAttestation.versionsChanged();

    await expect.element(screen.getByText("No updates need approval.")).toBeVisible();
    await expect.element(screen.getByText("v0.0.193", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Approved", { exact: true })).toBeVisible();
  } finally {
    unregister();
  }
});

it("offers a single Approve update button that approves locally and syncs to all paired devices, online or offline", async () => {
  const sharedCalls: Array<{ reviewId: string; targets: readonly string[] }> = [];
  let approved = false;
  const peers = [
    { label: "MacBook Air" as const, id: "air111111111", code: "", ready: true },
    { label: "iPhone" as const, id: "ios222222222", code: "", ready: false },
  ];
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        ...review(approved ? "tinfoil-2" : "tinfoil-1", "inference-release"),
        approvalState: approved ? "approved" : "required",
      },
    ],
    decide: async () => "cancelled",
    deviceSharing: async (command) => {
      if (command.action === "share") {
        sharedCalls.push({ reviewId: command.reviewId, targets: command.targets });
        approved = true;
      }
      return { pairing: false, online: true, peers, offers: [] };
    },
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await expect.element(screen.getByText(/Also syncs to:/)).toBeVisible();
    await expect.element(screen.getByText(/MacBook Air · air111, iPhone · ios222/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Approve on paired devices" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Approve here" }))
      .not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Approve update" }).click();

    await expect
      .poll(() => sharedCalls)
      .toEqual([{ reviewId: "tinfoil-1", targets: ["air111111111", "ios222222222"] }]);
    await expect
      .element(screen.getByText("Approved here and syncing to your paired devices."))
      .toBeVisible();
    // Approved details must not expose a separate manual Sync button.
    await screen.getByText("Approved", { exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Sync to paired devices" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Revoke approval" })).toBeVisible();
  } finally {
    unregister();
  }
});

it("refreshes paired devices before approving and shows automatic sync status without a manual sync button", async () => {
  const sharedCalls: Array<{ reviewId: string; targets: readonly string[] }> = [];
  let changed = 0;
  let approved = false;
  let peers: Array<{ label: "MacBook Pro"; id: string; code: string; ready: boolean }> = [];
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        ...review(approved ? "tinfoil-2" : "tinfoil-1", "inference-release"),
        approvalState: approved ? "approved" : "required",
      },
    ],
    decide: async () => "cancelled",
    deviceSharing: async (command) => {
      if (command.action === "share") {
        sharedCalls.push({ reviewId: command.reviewId, targets: command.targets });
        approved = true;
      }
      return { pairing: false, online: true, peers, offers: [] };
    },
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {
          changed++;
        }}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await expect.element(screen.getByRole("button", { name: "Approve update" })).toBeVisible();
    // Simulate a peer becoming paired before the user clicks Approve update.
    peers = [{ label: "MacBook Pro", id: "pro111111111", code: "", ready: false }];
    await screen.getByRole("button", { name: "Approve update" }).click();

    await expect
      .poll(() => sharedCalls)
      .toEqual([{ reviewId: "tinfoil-1", targets: ["pro111111111"] }]);
    expect(changed).toBe(1);
    await expect
      .element(screen.getByRole("button", { name: "Sync to paired devices" }))
      .not.toBeInTheDocument();
  } finally {
    unregister();
  }
});

it("shows automatic sync status on already-approved versions when paired devices exist", async () => {
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        ...review("tinfoil-1", "inference-release"),
        approvalState: "approved",
      },
    ],
    decide: async () => "cancelled",
    deviceSharing: async () => ({
      pairing: false,
      online: true,
      peers: [{ label: "MacBook Pro", id: "pro111111111", code: "", ready: true }],
      offers: [],
    }),
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        management
      />,
    );
    await expect.element(screen.getByText(/Syncs automatically to:/)).toBeVisible();
    await expect.element(screen.getByText(/MacBook Pro · pro111/)).toBeVisible();
    await screen.getByText("Approved", { exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Sync to paired devices" }))
      .not.toBeInTheDocument();
  } finally {
    unregister();
  }
});

it("shows Cancelled cleanly when authentication is cancelled on paired approval", async () => {
  const unregister = registerDeviceVersionOperations({
    review: async () => [review("tinfoil-1", "inference-release")],
    decide: async () => "cancelled",
    deviceSharing: async (command) => {
      if (command.action === "share") {
        throw new Error("Device authentication did not confirm this request.");
      }
      return {
        pairing: false,
        online: true,
        peers: [{ label: "MacBook Air", id: "air111111111", code: "", ready: false }],
        offers: [],
      };
    },
  });
  try {
    await using screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await expect.element(screen.getByText(/MacBook Air · air111/)).toBeVisible();
    await screen.getByRole("button", { name: "Approve update" }).click();
    await expect.element(screen.getByText("Cancelled.")).toBeVisible();
    await expect.element(screen.getByText("Error details")).not.toBeInTheDocument();
  } finally {
    unregister();
  }
});
