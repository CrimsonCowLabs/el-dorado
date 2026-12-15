import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// db.ts (imported transitively by imageStore.ts for dataDir) reads DATA_DIR at import
// time, so point it at a throwaway directory before dynamically importing imageStore.js
// -- same pattern as db.test.ts / audit.test.ts.
let tmpDir: string;
let saveImage: (typeof import("./imageStore.js"))["saveImage"];
let readImage: (typeof import("./imageStore.js"))["readImage"];
let isValidImageId: (typeof import("./imageStore.js"))["isValidImageId"];
let imagesDir: (typeof import("./imageStore.js"))["imagesDir"];
let userImagesDir: (typeof import("./imageStore.js"))["userImagesDir"];

/** A Stored Image saved straight under DATA_DIR/images, as before Users (#62). */
const UNOWNED_ID = `${"c".repeat(64)}.png`;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "opterm-image-store-test-"));
  process.env.DATA_DIR = tmpDir;
  mkdirSync(join(tmpDir, "images"));
  writeFileSync(join(tmpDir, "images", UNOWNED_ID), "saved before Users");
  ({ saveImage, readImage, isValidImageId, imagesDir, userImagesDir } = await import("./imageStore.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const PNG_BYTES_B64 = Buffer.from("not a real png but good enough for a byte round-trip").toString("base64");

describe("saveImage", () => {
  it("writes the image to disk under the User's own DATA_DIR/images/<user id>, once", () => {
    const stored = saveImage(1, PNG_BYTES_B64, "image/png");

    expect(stored.mimeType).toBe("image/png");
    expect(userImagesDir(1)).toBe(join(imagesDir, "1"));
    expect(existsSync(join(imagesDir, "1", stored.id))).toBe(true);
    expect(readFileSync(join(imagesDir, "1", stored.id))).toEqual(Buffer.from(PNG_BYTES_B64, "base64"));
  });

  it("is content-addressed: saving the same bytes twice reuses the same id and does not duplicate the file", () => {
    const first = saveImage(1, PNG_BYTES_B64, "image/png");
    const second = saveImage(1, PNG_BYTES_B64, "image/png");

    expect(second.id).toBe(first.id);
  });

  it("gives different bytes different ids", () => {
    const a = saveImage(1, PNG_BYTES_B64, "image/png");
    const b = saveImage(1, Buffer.from("different bytes entirely").toString("base64"), "image/png");

    expect(a.id).not.toBe(b.id);
  });

  it("encodes the mimeType into the id's extension so distinct mime types never collide on disk", () => {
    const asPng = saveImage(1, PNG_BYTES_B64, "image/png");
    const asJpeg = saveImage(1, PNG_BYTES_B64, "image/jpeg");

    expect(asPng.id).not.toBe(asJpeg.id);
    expect(asPng.id.endsWith(".png")).toBe(true);
    expect(asJpeg.id.endsWith(".jpg")).toBe(true);
  });

  it("throws for a mime type outside the supported set, rather than writing a file", () => {
    expect(() => saveImage(1, PNG_BYTES_B64, "image/bmp")).toThrow(/image\/bmp/);
  });
});

describe("readImage", () => {
  it("round-trips a saved image's bytes and mimeType", () => {
    const stored = saveImage(1, PNG_BYTES_B64, "image/webp");

    const read = readImage(1, stored.id);

    expect(read).not.toBeNull();
    expect(read?.mimeType).toBe("image/webp");
    expect(read?.bytes).toEqual(Buffer.from(PNG_BYTES_B64, "base64"));
  });

  it("returns null for an id that looks valid but was never saved", () => {
    expect(readImage(1, `${"a".repeat(64)}.png`)).toBeNull();
  });

  it("returns null for a malformed id, rather than throwing", () => {
    expect(() => readImage(1, "not-a-valid-id")).not.toThrow();
    expect(readImage(1, "not-a-valid-id")).toBeNull();
  });

  it("returns null for a path-traversal attempt instead of ever touching the filesystem outside imagesDir", () => {
    expect(readImage(1, "../../etc/passwd")).toBeNull();
    expect(readImage(1, "..%2f..%2fetc%2fpasswd.png")).toBeNull();
    expect(readImage(1, `${"a".repeat(64)}/../../../etc/passwd.png`)).toBeNull();
  });
});

describe("a Stored Image is its User's (#62)", () => {
  it("is not found for another User, though they know its id", () => {
    const stored = saveImage(1, PNG_BYTES_B64, "image/gif");

    expect(readImage(2, stored.id)).toBeNull();
    expect(readImage(1, stored.id)).not.toBeNull();
  });

  it("is each User's own when two save the same bytes", () => {
    const ann = saveImage(1, PNG_BYTES_B64, "image/jpeg");
    const bea = saveImage(2, PNG_BYTES_B64, "image/jpeg");

    expect(bea.id).toBe(ann.id);
    expect(existsSync(join(imagesDir, "2", bea.id))).toBe(true);
    expect(readImage(2, bea.id)?.bytes).toEqual(Buffer.from(PNG_BYTES_B64, "base64"));
  });

  it("saved before Users is moved to the first Admin's folder, theirs alone", () => {
    expect(existsSync(join(imagesDir, UNOWNED_ID))).toBe(false);
    expect(readImage(1, UNOWNED_ID)?.bytes.toString()).toBe("saved before Users");
    expect(readImage(2, UNOWNED_ID)).toBeNull();
  });
});

describe("isValidImageId", () => {
  it("accepts a well-formed sha256-hex + known-extension id", () => {
    expect(isValidImageId(`${"a".repeat(64)}.png`)).toBe(true);
    expect(isValidImageId(`${"b".repeat(64)}.jpg`)).toBe(true);
  });

  it("rejects anything with a path separator", () => {
    expect(isValidImageId("../../etc/passwd")).toBe(false);
    expect(isValidImageId(`${"a".repeat(64)}.png/../../etc/passwd`)).toBe(false);
  });

  it("rejects an unknown extension", () => {
    expect(isValidImageId(`${"a".repeat(64)}.bmp`)).toBe(false);
  });

  it("rejects a hash of the wrong length", () => {
    expect(isValidImageId(`${"a".repeat(10)}.png`)).toBe(false);
  });
});
