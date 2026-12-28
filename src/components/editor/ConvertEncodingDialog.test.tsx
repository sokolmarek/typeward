import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  opened: [] as string[],
  copies: [] as string[],
  readings: {
    "iso-8859-2": { encoding: "iso-8859-2", lines: ["p\u0159\u00edklad"], fits: true },
    "windows-1252": { encoding: "windows-1252", lines: ["p\u00f8\u00edklad"], fits: true },
    shift_jis: { encoding: "shift_jis", lines: ["p\ufffd"], fits: false },
  } as Record<string, { encoding: string; lines: string[]; fits: boolean }>,
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    previewTextEncoding: async (_root, _rel, encoding = "windows-1252") => h.readings[encoding],
    convertTextCopy: async (_root, rel, encoding) => {
      const copy = rel.replace(".tex", "-utf8.tex");
      h.copies.push(`${copy} from ${encoding}`);
      return copy;
    },
  });
});
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/lib/open-project", () => ({
  openProjectFile: async (rel: string) => h.opened.push(rel),
}));

import { ConvertEncodingDialog } from "./ConvertEncodingDialog";

beforeEach(() => {
  h.opened = [];
  h.copies = [];
});

describe("the dialog for a file that is not UTF-8", () => {
  it("shows how the text reads and converts a copy with the chosen encoding", async () => {
    const onClose = vi.fn();
    render(() => (
      <ConvertEncodingDialog projectRoot="/A" relPath="old.tex" onClose={onClose} />
    ));
    await screen.findByText("p\u00f8\u00edklad");
    const select = screen.getByLabelText<HTMLSelectElement>("Encoding of the original");
    expect(select.value).toBe("windows-1252");

    fireEvent.change(select, { target: { value: "iso-8859-2" } });
    await screen.findByText("p\u0159\u00edklad");
    fireEvent.click(screen.getByRole("button", { name: "Save a UTF-8 copy" }));

    await waitFor(() => expect(h.opened).toEqual(["old-utf8.tex"]));
    expect(h.copies).toEqual(["old-utf8.tex from iso-8859-2"]);
    expect(onClose).toHaveBeenCalled();
  });

  it("starts on the choice of the encoding, before the file is read", async () => {
    render(() => <ConvertEncodingDialog projectRoot="/A" relPath="old.tex" onClose={() => {}} />);
    const select = screen.getByLabelText("Encoding of the original");
    await waitFor(() => expect(document.activeElement).toBe(select));
    await screen.findByText("p\u00f8\u00edklad");
    expect(document.activeElement).toBe(select);
  });

  it("does not convert with an encoding that cannot be right", async () => {
    render(() => <ConvertEncodingDialog projectRoot="/A" relPath="old.tex" onClose={() => {}} />);
    const select = await screen.findByLabelText("Encoding of the original");
    await screen.findByText("p\u00f8\u00edklad");
    fireEvent.change(select, { target: { value: "shift_jis" } });
    await screen.findByText(/cannot be the right one/);
    expect(screen.getByRole("button", { name: "Save a UTF-8 copy" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});
