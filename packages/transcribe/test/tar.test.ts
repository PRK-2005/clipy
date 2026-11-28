import { describe, expect, it } from "vitest";
import { readTar } from "../src/tar.js";

/** One 512-byte ustar header, with a valid checksum. */
function header(name: string, size: number, type: string, prefix = ""): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100, "ascii"); // mode
  h.write("0000000\0", 108, "ascii"); // uid
  h.write("0000000\0", 116, "ascii"); // gid
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  h.write("00000000000\0", 136, "ascii"); // mtime
  h.write(type, 156, 1, "latin1");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  h.write(prefix, 345, 155, "utf8");
  h.fill(" ", 148, 156); // checksum is computed over spaces
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return h;
}

/** An entry: its header, then its data padded to a whole block. */
function entry(name: string, data: string | Buffer, type = "0", prefix = ""): Buffer {
  const body = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return Buffer.concat([header(name, body.length, type, prefix), padded]);
}

/** A whole archive: the entries, then the two zero blocks that end it. */
function archive(...entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.alloc(1024)]);
}

/** A pax extended-header record: "<length> <key>=<value>\n", where the length counts itself. */
function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let len = rest.length + 1;
  while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
  return `${len}${rest}`;
}

function read(buf: Buffer): Array<{ name: string; text: string }> {
  return [...readTar(buf)].map((e) => ({ name: e.name, text: e.data.toString("utf8") }));
}

describe("readTar", () => {
  it("reads a plain ustar file", () => {
    expect(read(archive(entry("model/tokens.txt", "hello")))).toEqual([{ name: "model/tokens.txt", text: "hello" }]);
  });

  it("reads files whose data spans several blocks, in order", () => {
    const big = "x".repeat(1300);
    expect(read(archive(entry("a.bin", big), entry("b.txt", "after")))).toEqual([
      { name: "a.bin", text: big },
      { name: "b.txt", text: "after" },
    ]);
  });

  it("strips a leading ./ from names", () => {
    expect(read(archive(entry("./model/encoder.onnx", "e")))[0].name).toBe("model/encoder.onnx");
  });

  it("joins the ustar prefix field to the name", () => {
    expect(read(archive(entry("decoder.onnx", "d", "0", "sherpa-onnx-model/int8")))[0].name).toBe("sherpa-onnx-model/int8/decoder.onnx");
  });

  it("strips ./ from a name that starts in the prefix field", () => {
    expect(read(archive(entry("decoder.onnx", "d", "0", "./model")))[0].name).toBe("model/decoder.onnx");
  });

  it("takes a GNU long name (type L) for the next file only", () => {
    const long = `${"deep/".repeat(30)}joiner.onnx`;
    expect(long.length).toBeGreaterThan(100);
    expect(read(archive(entry("././@LongLink", `${long}\0`, "L"), entry(long.slice(0, 99), "j"), entry("next.txt", "n")))).toEqual([
      { name: long, text: "j" },
      { name: "next.txt", text: "n" },
    ]);
  });

  it("takes a pax path record (type x) for the next file only", () => {
    const pax = `${paxRecord("mtime", "1700000000.5")}${paxRecord("path", "model/tokens with a long name.txt")}`;
    expect(read(archive(entry("PaxHeaders/tokens", pax, "x"), entry("tokens.txt", "t"), entry("other.txt", "o")))).toEqual([
      { name: "model/tokens with a long name.txt", text: "t" },
      { name: "other.txt", text: "o" },
    ]);
  });

  // A g header is never yielded either way; the `type === "g"` skip is what
  // keeps it from consuming a pending long name, which the next test checks.
  it("skips a pax global header (type g) and keeps the next file's own name", () => {
    const global = paxRecord("path", "not-this-name.txt");
    expect(read(archive(entry("pax_global_header", global, "g"), entry("tokens.txt", "t")))).toEqual([{ name: "tokens.txt", text: "t" }]);
  });

  it("keeps a pax path for its file when a global header comes in between", () => {
    const pax = paxRecord("path", "model/the real long name.txt");
    expect(read(archive(entry("PaxHeaders/x", pax, "x"), entry("pax_global_header", paxRecord("comment", "c"), "g"), entry("short.txt", "t")))).toEqual([
      { name: "model/the real long name.txt", text: "t" },
    ]);
  });

  it("skips directories and other non-file entries", () => {
    expect(
      read(archive(entry("model/", "", "5"), entry("model/link", "", "2"), entry("model/tokens.txt", "t"), entry("model/sub/", "", "5"))),
    ).toEqual([{ name: "model/tokens.txt", text: "t" }]);
  });

  it("reads an old-style entry with a NUL type and a contiguous file (type 7) as files", () => {
    expect(read(archive(entry("old.txt", "o", "\0"), entry("contig.bin", "c", "7"))).map((e) => e.name)).toEqual(["old.txt", "contig.bin"]);
  });

  it("stops at the first zero block, ignoring anything after it", () => {
    const afterEnd = entry("ghost.txt", "should not be read");
    const buf = Buffer.concat([entry("real.txt", "r"), Buffer.alloc(512), afterEnd]);
    expect(read(buf)).toEqual([{ name: "real.txt", text: "r" }]);
  });

  it("reads nothing from an empty archive", () => {
    expect(read(archive())).toEqual([]);
  });
});
