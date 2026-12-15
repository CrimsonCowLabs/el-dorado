// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ChooseOwnPassword from "./ChooseOwnPassword";

// The page a User signed in with a temporary password sees (#67): they enter it again and choose
// their own, through /auth/password, and the web app then opens.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fill(current: string, next: string, repeat = next) {
  fireEvent.change(screen.getByLabelText("Temporary password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
  fireEvent.change(screen.getByLabelText("Repeat the new password"), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
}

describe("ChooseOwnPassword", () => {
  it("changes the password with the temporary one as the current, then goes on", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = vi.fn();
    render(<ChooseOwnPassword onChanged={onChanged} />);
    fill("temporary one", "my own password");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/auth/password");
    expect(JSON.parse(String(init.body))).toEqual({ currentPassword: "temporary one", newPassword: "my own password" });
  });

  it("refuses a mismatch, or keeping the temporary password, without asking the server", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ChooseOwnPassword onChanged={() => {}} />);
    fill("temporary one", "my own password", "something else");
    expect(screen.getByRole("alert").textContent).toMatch(/don't match/);
    fill("temporary one", "temporary one");
    expect(screen.getByRole("alert").textContent).toMatch(/other than the temporary one/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's refusal, such as a wrong temporary password", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "That isn't your current password." }), { status: 403 })));
    const onChanged = vi.fn();
    render(<ChooseOwnPassword onChanged={onChanged} />);
    fill("wrong one", "my own password");
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't your current password/);
    expect(onChanged).not.toHaveBeenCalled();
  });
});
