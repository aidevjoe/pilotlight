// @vitest-environment jsdom
import "../test-setup.js";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog, Drawer, Modal } from "../components/ui/index.js";

function SingleModalHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        Open Modal
      </button>
      <Modal open={open} title="Sample Modal" onClose={() => setOpen(false)}>
        <button type="button" data-testid="inside">
          Inside Action
        </button>
      </Modal>
    </div>
  );
}

function NestedDialogHarness() {
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [itemExists, setItemExists] = useState(true);

  return (
    <div>
      <Drawer open={drawerOpen} title="Parent Drawer" onClose={() => setDrawerOpen(false)}>
        {itemExists && (
          <button type="button" data-testid="delete-btn" onClick={() => setConfirmOpen(true)}>
            Delete Item
          </button>
        )}
      </Drawer>
      <ConfirmDialog
        open={confirmOpen}
        title="Confirm Delete"
        message="Remove this item?"
        confirmLabel="Remove"
        danger
        onConfirm={() => setItemExists(false)}
        onClose={() => setConfirmOpen(false)}
      />
    </div>
  );
}

describe("useDialogLayer focus restoration", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("restores focus to the trigger button after closing a Modal", async () => {
    await act(async () => {
      root.render(<SingleModalHarness />);
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="trigger"]');
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger?.focus();
      trigger?.click();
    });

    const dialog = container.querySelector<HTMLDialogElement>("dialog");
    expect(dialog).toBeTruthy();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(dialog);
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(container.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("falls back focus to the parent Drawer when a nested ConfirmDialog unmounts its trigger", async () => {
    await act(async () => {
      root.render(<NestedDialogHarness />);
      await new Promise((r) => setTimeout(r, 20));
    });

    const deleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="delete-btn"]');
    expect(deleteBtn).toBeTruthy();

    await act(async () => {
      deleteBtn?.focus();
      deleteBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    const dialogs = container.querySelectorAll<HTMLDialogElement>("dialog");
    expect(dialogs.length).toBe(2);

    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Remove",
    );
    expect(confirmBtn).toBeTruthy();

    await act(async () => {
      confirmBtn?.click();
    });

    const remainingDrawer = container.querySelector<HTMLDialogElement>("dialog.pl-drawer");
    expect(remainingDrawer).toBeTruthy();
    expect(container.querySelector('[data-testid="delete-btn"]')).toBeNull();
    expect(document.activeElement).toBe(remainingDrawer);
  });
});
