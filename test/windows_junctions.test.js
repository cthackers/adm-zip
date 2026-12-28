"use strict";

const { expect } = require("chai");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");
const { STORED, craftZip } = require("./helpers");

// Node reports a junction as a link only if its target looks like "\??\C:\dir". With
// another notation of the same target it looks like an ordinary folder, so files outside
// of the folder were added to archives and overwritten when extracting.

const { isWin } = Utils;

describe("Windows junctions that look like ordinary folders", () => {
    let base, root, outside, link;

    beforeEach(() => {
        base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-junction-")));
        root = path.join(base, "root");
        outside = path.join(base, "outside");
        link = path.join(root, "sub", "link");
        fs.mkdirSync(path.join(root, "sub", "plain"), { recursive: true });
        fs.mkdirSync(path.join(outside, "deep"), { recursive: true });
        fs.writeFileSync(path.join(root, "sub", "plain", "inside.txt"), "inside");
        fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
        fs.writeFileSync(path.join(outside, "deep", "secret.txt"), "secret");
    });

    afterEach(() => {
        Utils.isWin = isWin;
        fs.rmSync(base, { recursive: true, force: true });
    });

    const files = (zip) =>
        zip
            .getEntries()
            .filter((entry) => !entry.isDirectory)
            .map((entry) => entry.entryName);

    const addFolder = {
        addLocalFolder: async (zip) => zip.addLocalFolder(root),
        addLocalFolderAsync: (zip) => new Promise((resolve, reject) => zip.addLocalFolderAsync(root, (done, err) => (err ? reject(err) : resolve()))),
        addLocalFolderPromise: (zip) => zip.addLocalFolderPromise(root)
    };
    const extract = {
        extractAllTo: async (zip) => zip.extractAllTo(root, true),
        extractAllToAsync: (zip) => zip.extractAllToAsync(root, true),
        extractEntryTo: async (zip) => zip.getEntries().forEach((entry) => zip.extractEntryTo(entry, root, true, true))
    };
    const archive = (...names) => craftZip(names.map((name) => ({ name, content: "from the archive", method: STORED })));

    async function expectNotPacked(options) {
        for (const [name, add] of Object.entries(addFolder)) {
            const zip = new Zip(options);
            await add(zip);
            expect(files(zip), name).to.eql(["sub/plain/inside.txt"]);
        }
    }

    async function expectNotExtracted(options) {
        for (const [name, run] of Object.entries(extract)) {
            for (const file of ["secret.txt", "deep/secret.txt", "new/file.txt"]) {
                const err = await run(new Zip(archive("sub/link/" + file), options)).then(
                    () => null,
                    (e) => e
                );
                expect(err, `${name} ${file}`).to.be.an("error");
            }
        }
        expect(fs.readdirSync(outside).sort()).to.eql(["deep", "secret.txt"]);
        expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).to.equal("secret");
        expect(fs.readFileSync(path.join(outside, "deep", "secret.txt"), "utf8")).to.equal("secret");
    }

    describe("simulated", () => {
        // a symlink that lstat and realpath don't recognize, like Node does with these junctions
        function junctionFs(native = fs.realpathSync.native) {
            const hidden = (file) => path.resolve(String(file)) === link;
            const inLink = (file) => path.resolve(String(file)).startsWith(link);
            const realpathSync = (file, ...args) => (inLink(file) ? path.resolve(file) : fs.realpathSync(file, ...args));
            realpathSync.native = native;
            return Object.assign({}, fs, {
                // Windows has no /proc, which would reveal the symlink
                statSync: (file, ...args) => {
                    if (String(file).startsWith("/proc")) throw new Error("ENOENT");
                    return fs.statSync(file, ...args);
                },
                lstatSync: (file, ...args) => (hidden(file) ? fs.statSync : fs.lstatSync)(file, ...args),
                lstat: (file, ...args) => (hidden(file) ? fs.stat : fs.lstat)(file, ...args),
                realpath: (file, cb) => (inLink(file) ? cb(null, path.resolve(file)) : fs.realpath(file, cb)),
                realpathSync
            });
        }

        beforeEach(function () {
            // real symlinks need special rights on Windows, the test below covers it
            if (isWin) this.skip();
            fs.symlinkSync(outside, link);
            Utils.isWin = true;
        });

        it("are not followed when packing", () => expectNotPacked({ fs: junctionFs() }));

        it("are not followed when extracting", () => expectNotExtracted({ fs: junctionFs() }));

        // "/" is the only path that is a whole drive here
        const drive = (file) => {
            const resolved = path.resolve(file);
            return resolved.startsWith(link) ? path.join("/", path.relative(link, resolved)) : fs.realpathSync.native(file);
        };

        it("a drive that is mounted in the folder is still used", async () => {
            for (const [name, add] of Object.entries(addFolder)) {
                const zip = new Zip({ fs: junctionFs(drive) });
                await add(zip);
                expect(files(zip), name).to.have.members(["sub/plain/inside.txt", "sub/link/secret.txt", "sub/link/deep/secret.txt"]);
            }
            for (const [name, run] of Object.entries(extract)) {
                await run(new Zip(archive(`sub/link/${name}.txt`, `sub/link/deep/${name}.txt`), { fs: junctionFs(drive) }));
                expect(fs.existsSync(path.join(outside, name + ".txt")), name).to.equal(true);
                expect(fs.existsSync(path.join(outside, "deep", name + ".txt")), name).to.equal(true);
            }
        });

        it("a junction on a mounted drive is not followed", async () => {
            const native = (file) => (path.resolve(file).startsWith(path.join(link, "deep")) ? "D:/elsewhere" : drive(file));
            const zip = new Zip({ fs: junctionFs(native) });
            zip.addLocalFolder(root);
            expect(files(zip)).to.have.members(["sub/plain/inside.txt", "sub/link/secret.txt"]);
            expect(() => new Zip(archive("sub/link/deep/a.txt"), { fs: junctionFs(native) }).extractAllTo(root, true)).to.throw(/in the way/);
        });

        it("folders are used when Windows can't resolve them", async () => {
            const failing = () => {
                throw new Error("EISDIR");
            };
            for (const [name, add] of Object.entries(addFolder)) {
                const zip = new Zip({ fs: junctionFs(failing) });
                await add(zip);
                expect(files(zip), name).to.include("sub/plain/inside.txt");
            }
            new Zip(archive("sub/plain/a.txt"), { fs: junctionFs(failing) }).extractAllTo(root, true);
            expect(fs.existsSync(path.join(root, "sub", "plain", "a.txt"))).to.equal(true);
        });

        it("names that only differ in case are inside", () => {
            const upper = (file) => (path.resolve(file) === root ? root.toUpperCase() : fs.realpathSync.native(file));
            new Zip(archive("sub/plain/a.txt"), { fs: junctionFs(upper) }).extractAllTo(root, true);
            expect(fs.existsSync(path.join(root, "sub", "plain", "a.txt"))).to.equal(true);
        });
    });

    // Node can't create such a junction, so the data is written by Windows itself
    function createJunction(target) {
        const text = Buffer.from(target, "utf16le");
        const data = Buffer.alloc(16 + text.length + 4);
        data.writeUInt32LE(0xa0000003, 0); // IO_REPARSE_TAG_MOUNT_POINT
        data.writeUInt16LE(data.length - 8, 4);
        data.writeUInt16LE(text.length, 10); // length of the target
        data.writeUInt16LE(text.length + 2, 12); // offset of the empty display name
        text.copy(data, 16);
        const script = `
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class Junction {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle handle, uint code, byte[] input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);
    public static void Create(string path, byte[] data) {
        using (var handle = CreateFileW(path, 0x40000000, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            int returned;
            if (handle.IsInvalid || !DeviceIoControl(handle, 0x900A4, data, data.Length, IntPtr.Zero, 0, out returned, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
"@
[Junction]::Create($env:JUNCTION_PATH, [Convert]::FromBase64String($env:JUNCTION_DATA))
`;
        const env = Object.assign({}, process.env, { JUNCTION_PATH: link, JUNCTION_DATA: data.toString("base64") });
        const encoded = Buffer.from(script, "utf16le").toString("base64");
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { env });
    }

    (isWin ? it : it.skip)("are not followed on Windows", async function () {
        this.timeout(60000);
        fs.mkdirSync(link);
        createJunction("\\??\\Global\\" + outside);
        try {
            // otherwise this does not test anything
            expect(fs.lstatSync(link).isSymbolicLink(), "looks like a link").to.equal(false);
            expect(fs.readFileSync(path.join(link, "secret.txt"), "utf8")).to.equal("secret");
            await expectNotPacked();
            await expectNotExtracted();
        } finally {
            fs.rmdirSync(link); // the junction only, before the folder is deleted
        }
    });
});
