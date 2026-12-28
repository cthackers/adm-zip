"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// Another user who can write to the target folder could replace a folder in it by a
// symlink after the path was checked and before it was used, or place a hard link in it,
// and have files outside of the target overwritten.

const isWin = process.platform === "win32";
const isLinux = process.platform === "linux";
const isRoot = !isWin && process.getuid() === 0;

(isWin ? describe.skip : describe)("extracting to a folder that others can change", () => {
    let base, target, outside;

    beforeEach(() => {
        base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-links-")));
        target = path.join(base, "target");
        outside = path.join(base, "outside");
        reset();
    });

    afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

    // the same layout below the target and outside, so that every operation that follows
    // a symlink finds something it could damage
    function reset() {
        for (const root of [target, outside]) {
            fs.rmSync(root, { recursive: true, force: true });
            fs.mkdirSync(path.join(root, "dir"), { recursive: true });
            fs.writeFileSync(path.join(root, "old.txt"), "original");
            fs.writeFileSync(path.join(root, "locked.txt"), "original", { mode: 0o400 });
            fs.chmodSync(path.join(root, "dir"), 0o755);
            fs.utimesSync(path.join(root, "dir"), 1000, 1000);
        }
        fs.mkdirSync(path.join(target, "sub"));
        for (const name of fs.readdirSync(target)) if (name !== "sub") fs.renameSync(path.join(target, name), path.join(target, "sub", name));
    }

    const snapshot = (root) =>
        fs.readdirSync(root).map((name) => {
            const file = path.join(root, name);
            const stat = fs.lstatSync(file);
            return [name, (stat.mode & 0o777).toString(8), stat.mtimeMs, stat.isFile() ? fs.readFileSync(file, "utf8") : snapshot(file)];
        });

    const archive = craftZip([
        { name: "sub/dir/", content: "", method: STORED, mode: 0o040700 },
        { name: "sub/new/", content: "", method: STORED, mode: 0o040700 },
        { name: "sub/created.txt", content: "from the archive", method: DEFLATED, mode: 0o100644 },
        { name: "sub/deep/created.txt", content: "from the archive", method: STORED, mode: 0o100644 },
        { name: "sub/locked.txt", content: "from the archive", method: DEFLATED, mode: 0o100644 },
        { name: "sub/old.txt", content: "from the archive", method: STORED, mode: 0o100600 }
    ]);

    const extract = {
        extractAllTo: async (options) => new Zip(archive, options).extractAllTo(target, true, true),
        extractAllToAsync: (options) => new Zip(archive, options).extractAllToAsync(target, true, true),
        extractEntryTo: async (options) => {
            const zip = new Zip(archive, options);
            for (const entry of zip.getEntries()) if (!entry.isDirectory) zip.extractEntryTo(entry, target, true, true, true);
        }
    };

    const sub = () => path.join(target, "sub");
    const swap = () => {
        fs.renameSync(sub(), path.join(base, "moved"));
        fs.symlinkSync(outside, sub());
    };
    const swapBack = () => {
        fs.unlinkSync(sub());
        fs.renameSync(path.join(base, "moved"), sub());
    };

    // the real fs, calling the hook before and after every synchronous operation
    function hookedFs(before, after) {
        const hooked = Object.assign({}, fs);
        for (const name of Object.keys(fs)) {
            if (!name.endsWith("Sync")) continue;
            hooked[name] = (...args) => {
                before(name);
                try {
                    return fs[name](...args);
                } finally {
                    after(name);
                }
            };
        }
        return hooked;
    }

    for (const [name, run] of Object.entries(extract)) {
        // needs /proc/self/fd, other systems have no way to be safe against every timing
        for (const restore of [false, true]) {
            const title = restore ? "for the time of any single operation" : "before any operation";
            (isLinux ? it : it.skip)(`${name} never leaves the target when a folder is replaced ${title}`, async () => {
                let position = 0;
                let reached = true;
                for (; reached; position++) {
                    reset();
                    const untouched = JSON.stringify(snapshot(outside));
                    let count = 0;
                    reached = false;
                    const before = () => {
                        if (count++ === position) {
                            reached = true;
                            swap();
                        }
                    };
                    const after = () => {
                        if (restore && count === position + 1) swapBack();
                    };
                    await run({ fs: hookedFs(before, after) }).catch(() => {});
                    expect(JSON.stringify(snapshot(outside)), `replaced at operation ${position}`).to.equal(untouched);
                    fs.rmSync(path.join(base, "moved"), { recursive: true, force: true });
                }
                expect(position, "operations tried").to.be.above(50);
            });
        }

        it(`${name} replaces a hard link instead of changing the linked file`, async () => {
            fs.unlinkSync(path.join(sub(), "old.txt"));
            fs.linkSync(path.join(outside, "old.txt"), path.join(sub(), "old.txt"));
            await run();
            expect(fs.readFileSync(path.join(outside, "old.txt"), "utf8")).to.equal("original");
            expect(fs.readFileSync(path.join(sub(), "old.txt"), "utf8")).to.equal("from the archive");
            expect(fs.statSync(path.join(outside, "old.txt")).nlink).to.equal(1);
        });

        it(`${name} extracts everything without a usable /proc`, async () => {
            const withoutProc = hookedFs(
                () => {},
                () => {}
            );
            withoutProc.statSync = (file, ...args) => {
                if (String(file).startsWith("/proc")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
                return fs.statSync(file, ...args);
            };
            fs.chmodSync(path.join(sub(), "old.txt"), 0);
            await run({ fs: withoutProc });
            const files = ["created.txt", "deep/created.txt", "locked.txt", "old.txt"];
            for (const file of files) expect(fs.readFileSync(path.join(sub(), file), "utf8")).to.equal("from the archive");
        });
    }

    it("extractAllToAsync notices a folder that was replaced while the entry was decompressed", async () => {
        const zip = new Zip(craftZip([{ name: "sub/created.txt", content: "x".repeat(100000), method: DEFLATED }]));
        const untouched = JSON.stringify(snapshot(outside));
        const promise = zip.extractAllToAsync(target, true);
        swap();
        const err = await promise.then(
            () => null,
            (e) => e
        );
        expect(err).to.be.an("error");
        expect(JSON.stringify(snapshot(outside))).to.equal(untouched);
    });

    it("a replaced hard link keeps its permissions", () => {
        const file = path.join(sub(), "old.txt");
        fs.chmodSync(file, 0o604);
        fs.linkSync(file, path.join(outside, "link.txt"));
        new Zip(archive).extractAllTo(target, true);
        expect((fs.statSync(file).mode & 0o777).toString(8)).to.equal("604");
    });

    it("without overwrite existing files, links and their times stay as they are", () => {
        const file = path.join(sub(), "old.txt");
        fs.linkSync(file, path.join(outside, "link.txt"));
        fs.utimesSync(file, 1000, 1000);
        new Zip(archive).extractAllTo(target, false);
        expect(fs.readFileSync(file, "utf8")).to.equal("original");
        expect(fs.statSync(file).nlink).to.equal(2);
        expect(fs.statSync(file).mtimeMs).to.equal(1000000);
    });

    it("the target itself may be a symlink and does not have to exist", () => {
        const link = path.join(base, "link");
        fs.symlinkSync(target, link);
        new Zip(archive).extractAllTo(path.join(link, "some", "where"), true);
        expect(fs.readFileSync(path.join(target, "some", "where", "sub", "deep", "created.txt"), "utf8")).to.equal("from the archive");
    });

    (isRoot ? it.skip : it)("errors show the real path", () => {
        fs.chmodSync(sub(), 0o500);
        try {
            const zip = new Zip(craftZip([{ name: "sub/created.txt", content: "a", method: STORED }]));
            expect(() => zip.extractAllTo(target, true))
                .to.throw(/EACCES/)
                .with.property("message")
                .that.includes(path.join(sub(), "created.txt"));
        } finally {
            fs.chmodSync(sub(), 0o700);
        }
    });
});
