"use strict";

// Issue 409: https://github.com/cthackers/adm-zip/issues/409
// Utils.prototype.makeDir split the path on sep, initialized resolvedPath to
// parts[0], and then skipped any segment where `!name || name.endsWith(":")`.
// That hack was meant to avoid re-adding the root or a Windows drive letter,
// but it broke two real cases:
//   1. On POSIX, any path component ending with ":" (which is a valid filename
//      character) was silently dropped, creating the wrong directory and
//      leaving the intended path missing (ENOENT on write/chmod).
//   2. Relative paths without a leading "." or separator (e.g. "out/sub") did
//      not match the skip condition on index 0, so parts[0] was appended to
//      itself ("out/out") and mkdirSync threw ENOENT.
//
// makeDir now uses path.parse() to separate the platform root (including
// Windows drive letters and UNC shares) from the directory segments to walk.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Zip = require("../../adm-zip");
const Utils = require("../../util/utils");

const OUT = path.join(__dirname, "out");

function mockFsRecorder(existing = new Set(), files = new Set()) {
    const created = [];
    const statSync = (p) => {
        if (files.has(p)) return { isFile: () => true, isDirectory: () => false };
        if (existing.has(p) || created.includes(p)) return { isFile: () => false, isDirectory: () => true };
        const err = new Error(`ENOENT: no such file or directory, stat '${p}'`);
        err.code = "ENOENT";
        throw err;
    };
    const mkdirSync = (p) => {
        created.push(p);
    };
    return { fs: { statSync, mkdirSync }, created };
}

describe("ADM-ZIP - Issue 409 - makeDir paths with colons and relative paths", () => {
    afterEach(() => {
        fs.rmSync(OUT, { recursive: true, force: true });
    });

    (process.platform === "win32" ? it.skip : it)("extractAllTo extracts into a target path containing a directory ending in ':'", () => {
        const zip = new Zip();
        zip.addFile("zipfile/file.json", Buffer.from('{"ok":true}'));

        const target = path.join(OUT, "path:");
        zip.extractAllTo(target, true);

        const extracted = path.join(target, "zipfile", "file.json");
        assert.strictEqual(fs.readFileSync(extracted, "utf8"), '{"ok":true}');
        assert.strictEqual(fs.existsSync(path.join(OUT, "zipfile")), false, "must not drop 'path:' and create sibling directory");
    });

    (process.platform === "win32" ? it.skip : it)("extractAllToAsync extracts into a target path containing a directory ending in ':'", async () => {
        const zip = new Zip();
        zip.addFile("zipfile/file.json", Buffer.from('{"async":true}'));

        const target = path.join(OUT, "path:");
        await zip.extractAllToAsync(target, true);

        const extracted = path.join(target, "zipfile", "file.json");
        assert.strictEqual(fs.readFileSync(extracted, "utf8"), '{"async":true}');
    });

    (process.platform === "win32" ? it.skip : it)("extractAllTo extracts archive entries with directories ending in ':'", () => {
        const zip = new Zip();
        zip.addFile("dir:/nested/file.txt", Buffer.from("hello"));

        zip.extractAllTo(OUT, true);

        assert.strictEqual(fs.readFileSync(path.join(OUT, "dir:", "nested", "file.txt"), "utf8"), "hello");
        assert.strictEqual(fs.existsSync(path.join(OUT, "nested")), false, "must not drop 'dir:' segment");
    });

    it("writeZip creates missing parent directories for a relative path", () => {
        fs.mkdirSync(OUT, { recursive: true });
        const zip = new Zip();
        zip.addFile("hello.txt", Buffer.from("world"));

        const prevCwd = process.cwd();
        try {
            process.chdir(OUT);
            zip.writeZip(path.join("reldir", "sub", "out.zip"));
        } finally {
            process.chdir(prevCwd);
        }

        const written = path.join(OUT, "reldir", "sub", "out.zip");
        assert.strictEqual(fs.existsSync(written), true);
        assert.strictEqual(new Zip(written).readAsText("hello.txt"), "world");
    });

    it("throws FILE_IN_THE_WAY when an intermediate path component is a file", () => {
        fs.mkdirSync(OUT, { recursive: true });
        const blocker = path.join(OUT, "blocker");
        fs.writeFileSync(blocker, "not a dir");

        const u = new Utils({ fs });
        assert.throws(() => u.makeDir(path.join(blocker, "child")), /file in the way/i);
    });

    it("creates POSIX directories ending in ':' and relative paths without dropping or duplicating segments", () => {
        const rec1 = mockFsRecorder(new Set(["/usr", "/usr/app"]));
        const u1 = new Utils({ fs: rec1.fs });
        u1.sep = "/";
        u1.makeDir("/usr/app/path:/zipfile");
        assert.deepStrictEqual(rec1.created, ["/usr/app/path:", "/usr/app/path:/zipfile"]);

        const rec2 = mockFsRecorder();
        const u2 = new Utils({ fs: rec2.fs });
        u2.sep = "/";
        u2.makeDir("a/b/c");
        assert.deepStrictEqual(rec2.created, ["a", "a/b", "a/b/c"]);
    });

    it("preserves Windows drive letters, drive-relative roots, and UNC roots", () => {
        const recDrive = mockFsRecorder();
        const uDrive = new Utils({ fs: recDrive.fs });
        uDrive.sep = "\\";
        uDrive.makeDir("C:\\app\\sub");
        assert.deepStrictEqual(recDrive.created, ["C:\\app", "C:\\app\\sub"]);

        const recDriveRel = mockFsRecorder();
        const uDriveRel = new Utils({ fs: recDriveRel.fs });
        uDriveRel.sep = "\\";
        uDriveRel.makeDir("C:app\\sub");
        assert.deepStrictEqual(recDriveRel.created, ["C:app", "C:app\\sub"]);

        const recUnc = mockFsRecorder();
        const uUnc = new Utils({ fs: recUnc.fs });
        uUnc.sep = "\\";
        uUnc.makeDir("\\\\server\\share\\app\\sub");
        assert.deepStrictEqual(recUnc.created, ["\\\\server\\share\\app", "\\\\server\\share\\app\\sub"]);
    });

    it("handles custom fs errors where ENOENT is set on err.code", () => {
        const created = [];
        const customFs = {
            statSync: (p) => {
                if (created.includes(p)) return { isFile: () => false, isDirectory: () => true };
                const err = new Error("not found");
                err.code = "ENOENT";
                throw err;
            },
            mkdirSync: (p) => created.push(p)
        };
        const u = new Utils({ fs: customFs });
        u.sep = "/";
        u.makeDir("/tmp/dir");
        assert.deepStrictEqual(created, ["/tmp", "/tmp/dir"]);
    });
});
