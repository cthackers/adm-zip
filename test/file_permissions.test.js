"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");
const { STORED, craftZip } = require("./helpers");

// Every written file was set to 0666, whatever the process umask, so any local user
// could change extracted files and saved archives. An archive could also change the
// permissions of the folder it was extracted to.

const isWin = process.platform === "win32";
const isRoot = !isWin && process.getuid() === 0;
const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);
const open = (...entries) => new Zip(craftZip(entries.map((e) => Object.assign({ content: "", method: STORED }, e))));

(isWin ? describe.skip : describe)("permissions of written files", () => {
    let target;
    let umask;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-permissions-"));
        umask = process.umask(0o027);
    });

    afterEach(() => {
        process.umask(umask);
        fs.chmodSync(target, 0o700);
        fs.rmSync(target, { recursive: true, force: true });
    });

    const extract = {
        extractAllTo: async (zip, keep) => zip.extractAllTo(target, true, keep),
        extractAllToAsync: (zip, keep) => zip.extractAllToAsync(target, true, keep),
        extractEntryTo: async (zip, keep) => zip.getEntries().forEach((e) => e.isDirectory || zip.extractEntryTo(e, target, true, true, keep))
    };

    for (const [name, run] of Object.entries(extract)) {
        describe(name, () => {
            it("creates files with the permissions the umask allows", async () => {
                await run(open({ name: "a.txt", content: "a", mode: 0o100777 }, { name: "dir/b.txt", content: "b" }), false);
                expect(modeOf(path.join(target, "a.txt"))).to.equal("640");
                expect(modeOf(path.join(target, "dir/b.txt"))).to.equal("640");
            });

            it("keeps the permissions of an overwritten file", async () => {
                const file = path.join(target, "a.txt");
                fs.writeFileSync(file, "old", { mode: 0o600 });
                await run(open({ name: "a.txt", content: "new" }), false);
                expect(fs.readFileSync(file, "utf8")).to.equal("new");
                expect(modeOf(file)).to.equal("600");
            });

            it("still overwrites a read-only file, without opening it to others", async () => {
                const file = path.join(target, "a.txt");
                fs.writeFileSync(file, "old", { mode: 0o440 });
                await run(open({ name: "a.txt", content: "new" }), false);
                expect(fs.readFileSync(file, "utf8")).to.equal("new");
                expect(modeOf(file)).to.equal(isRoot ? "440" : "640");
            });

            it("applies the archived permissions when asked to", async () => {
                await run(open({ name: "run.sh", content: "a", mode: 0o100755 }, { name: "none.txt", content: "b", mode: 0 }), true);
                expect(modeOf(path.join(target, "run.sh"))).to.equal("755");
                expect(modeOf(path.join(target, "none.txt"))).to.equal("640");
            });
        });
    }

    for (const name of ["extractAllTo", "extractAllToAsync"]) {
        for (const root of ["./", "/", "../", "x/../"]) {
            it(`${name} does not let ${JSON.stringify(root)} change the target folder`, async () => {
                await extract[name](open({ name: root, mode: 0o040777 }, { name: "sub/", mode: 0o040711 }), true);
                expect(modeOf(target)).to.equal("700");
                expect(modeOf(path.join(target, "sub"))).to.equal("711");
            });
        }
    }

    it("writeZip and writeZipPromise respect the umask", async () => {
        const zip = open({ name: "a.txt", content: "a" });
        zip.writeZip(path.join(target, "sync.zip"));
        await zip.writeZipPromise(path.join(target, "async.zip"));
        expect(modeOf(path.join(target, "sync.zip"))).to.equal("640");
        expect(modeOf(path.join(target, "async.zip"))).to.equal("640");
    });

    (isRoot ? it.skip : it)("reports the original error when a file cannot be created", (done) => {
        fs.chmodSync(target, 0o500);
        const file = path.join(target, "a.txt");
        const utils = new Utils();
        expect(() => utils.writeFileTo(file, Buffer.from("a"), true)).to.throw(/EACCES/);
        utils.writeFileToAsync(file, Buffer.from("a"), true, (success) => {
            expect(success).to.equal(false);
            done();
        });
    });
});
