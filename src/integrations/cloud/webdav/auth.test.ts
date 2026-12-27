import { expect, it, vi } from "vitest";

const keyring = vi.hoisted(() => new Map<string, string>());

vi.mock("~/integrations/auth/credentials", () => ({
  setCredential: async (key: { account: string }, secret: string) => {
    keyring.set(key.account, secret);
  },
  deleteCredential: async (key: { account: string }) => {
    keyring.delete(key.account);
  },
}));
vi.mock("./ipc", () => ({
  webdavValidateHost: async () => {
    throw "invalid WebDAV URL: enter the username and password in their own fields, not in the address";
  },
  webdavEnrollProbe: async () => true,
}));

import { connectWebdav } from "./auth";

it("stores no password when the address is refused", async () => {
  await expect(
    connectWebdav({
      url: "https://me:app-password@dav.example.com/files/me/",
      username: "me",
      password: "app-password",
      allowPrivateHost: false,
    }),
  ).rejects.toContain("in their own fields");
  expect(keyring.size).toBe(0);
});
