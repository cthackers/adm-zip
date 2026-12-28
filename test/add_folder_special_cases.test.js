"use strict";

const { expect } = require("chai");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { collectCalls } = require("./helpers");

describe("adding folders", () => {
    let dir;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-folder-"));
        for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "e.md"]) fs.writeFileSync(path.join(dir, name), name);
    });

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const names = (zip) =>
        zip
            .getEntries()
            .map((entry) => entry.entryName)
            .sort();

    const methods = {
        addLocalFolder: async (zip, filter) => zip.addLocalFolder(dir, "", filter),
        addLocalFolderAsync: (zip, filter) => new Promise((resolve, reject) => zip.addLocalFolderAsync(dir, (done, err) => (err ? reject(err) : resolve()), "", filter)),
        addLocalFolderPromise: (zip, filter) => zip.addLocalFolderPromise(dir, { filter })
    };

    for (const [method, add] of Object.entries(methods)) {
        // these flags make a RegExp continue where its last match ended
        for (const filter of [/\.txt$/g, /^\w\.txt$/y]) {
            it(`${method} adds all files that match ${filter}`, async () => {
                for (let i = 0; i < 2; i++) {
                    const zip = new Zip();
                    await add(zip, filter);
                    expect(names(zip)).to.eql(["a.txt", "b.txt", "c.txt", "d.txt"]);
                }
            });
        }

        (process.platform === "win32" ? it.skip : it)(`${method} adds named pipes as empty files`, async () => {
            execFileSync("mkfifo", [path.join(dir, "pipe")]);
            const zip = new Zip();
            await add(zip);
            expect(names(zip)).to.eql(["a.txt", "b.txt", "c.txt", "d.txt", "e.md", "pipe"]);
            expect(zip.readFile("pipe")).to.have.length(0);
        });
    }

    // Linux only: it lists the open files of the process
    (fs.existsSync("/proc/self/fd") ? it : it.skip)("the folder is not left open", async () => {
        const isOpen = () =>
            fs.readdirSync("/proc/self/fd").some((fd) => {
                try {
                    return fs.readlinkSync("/proc/self/fd/" + fd).startsWith(fs.realpathSync(dir));
                } catch (e) {
                    return false; // closed in the meantime
                }
            });
        for (const [method, add] of Object.entries(methods)) {
            await add(new Zip());
            expect(isOpen(), method).to.equal(false);
        }
    });

    describe("addLocalFolderAsync reports errors once", () => {
        const failing = (method) => {
            const error = new Error("EACCES: permission denied");
            const fails = (file) => path.basename(String(file)) === "b.txt";
            return Object.assign({}, fs, {
                [method]: (file, ...args) => {
                    if (!fails(file)) return fs[method](file, ...args);
                    if (method.endsWith("Sync")) throw error;
                    setImmediate(args[args.length - 1], error);
                }
            });
        };

        for (const method of ["statSync", "stat", "readFile"]) {
            it(`from ${method}`, async () => {
                const zip = new Zip({ fs: failing(method) });
                const calls = await collectCalls((callback) => zip.addLocalFolderAsync(dir, callback));
                expect(calls).to.have.length(1);
                expect(calls[0][0]).to.equal(undefined);
                expect(calls[0][1]).to.match(/EACCES/);
            });
        }
    });
});
