import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { certificateExpiry } from "./certificate.ts";

test("срок сертификата читается из P12, неверный пароль — понятная ошибка", () => {
  const dir = mkdtempSync(join(tmpdir(), "bank-cert-"));
  try {
    const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
    run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "k.pem", "-out", "c.pem", "-days", "10", "-subj", "/CN=test");
    run("pkcs12", "-export", "-inkey", "k.pem", "-in", "c.pem", "-out", "c.p12", "-passout", "pass:secret");
    const pfx = readFileSync(join(dir, "c.p12"));
    const day = certificateExpiry(pfx, "secret");
    const left = (Date.parse(`${day}T00:00:00Z`) - Date.now()) / 86400_000;
    assert.ok(left > 8 && left < 11, String(day));
    assert.throws(() => certificateExpiry(pfx, "wrong"), /Проверьте файл и пароль/);
    assert.throws(() => certificateExpiry(Buffer.from("not a certificate"), "x"), /Проверьте файл и пароль/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
