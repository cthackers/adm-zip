"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");

describe("creating missing folders", () => {
    const { isWin } = Utils;
    const cwd = process.cwd();
    let dir;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-makedir-"));
        process.chdir(dir);
    });

    afterEach(() => {
        process.chdir(cwd);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const createZip = (name) => {
        const zip = new Zip();
        zip.addFile(name, Buffer.from("content"));
        return zip;
    };

    for (const target of ["a.zip", "one/a.zip", "one/two/a.zip", "./one/a.zip", "one//two/a.zip", "one/../two/a.zip"]) {
        it(`writeZip("${target}")`, () => {
            createZip("a.txt").writeZip(target);
            expect(new Zip(path.join(dir, target)).readAsText("a.txt")).to.equal("content");
        });
    }

    // only Windows doesn't allow these names
    (isWin ? describe.skip : describe)("with names that end with a colon", () => {
        const read = (...names) => fs.readFileSync(path.join(dir, ...names), "utf8");

        it("in the target", async () => {
            createZip("sub/a.txt").extractAllTo(path.join(dir, "sync:", "out"), true);
            await createZip("sub/a.txt").extractAllToAsync(path.join(dir, "async:", "out"), true);
            createZip("a.txt").writeZip(path.join(dir, "zip:", "a.zip"));
            expect(read("sync:", "out", "sub", "a.txt")).to.equal("content");
            expect(read("async:", "out", "sub", "a.txt")).to.equal("content");
            expect(fs.readdirSync(dir).sort()).to.eql(["async:", "sync:", "zip:"]);
        });

        it("in the archive", () => {
            createZip("sub:/deep/a.txt").extractAllTo(dir, true);
            expect(read("sub:", "deep", "a.txt")).to.equal("content");
        });
    });

    const windowsPaths = {
        "C:\\app\\sub": ["C:\\app", "C:\\app\\sub"],
        "C:/app/sub": ["C:/app", "C:/app\\sub"],
        "C:app\\sub": ["C:app", "C:app\\sub"],
        "app\\sub": ["app", "app\\sub"],
        "\\app": ["\\app"],
        "\\\\server\\share\\app\\sub": ["\\\\server\\share\\app", "\\\\server\\share\\app\\sub"],
        "\\\\?\\C:\\app": ["\\\\?\\C:\\app"],
        "C:\\": []
    };

    for (const [folder, expected] of Object.entries(windowsPaths)) {
        it(`Windows path ${folder}`, () => {
            const created = [];
            const utils = new Utils({
                fs: {
                    statSync: () => {
                        throw Object.assign(new Error("not found"), { code: "ENOENT" });
                    },
                    mkdirSync: (name) => created.push(name)
                }
            });
            utils.sep = "\\";
            utils.makeDir(folder);
            expect(created).to.eql(expected);
        });
    }

    it("reports a file that is in the way", () => {
        fs.writeFileSync("file", "");
        expect(() => createZip("a.txt").writeZip("file/sub/a.zip")).to.throw(/in the way/);
    });
});
