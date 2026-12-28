"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");
const { STORED, craftZip } = require("./helpers");

// Windows does not allow some characters in file names. Extracting such a file failed and
// the files after it were not extracted (issue #174). They are replaced like in other
// tools, but only on Windows.

const { isWin } = Utils;
const list = (names) => new Zip(craftZip(names.map((name) => ({ name, content: name.endsWith("/") ? "" : name, method: STORED }))));

describe("names that Windows does not allow", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-names-"));
    });

    afterEach(() => {
        Utils.isWin = isWin;
        fs.rmSync(target, { recursive: true, force: true });
    });

    const extracted = (folder = target, prefix = "") =>
        fs
            .readdirSync(folder, { withFileTypes: true })
            .flatMap((item) => (item.isDirectory() ? extracted(path.join(folder, item.name), prefix + item.name + "/") : [prefix + item.name]))
            .sort();

    const extract = {
        extractAllTo: async (zip) => zip.extractAllTo(target, true),
        extractAllToAsync: (zip) => zip.extractAllToAsync(target, true),
        "extractAllToAsync with a callback": (zip) => new Promise((resolve, reject) => zip.extractAllToAsync(target, true, false, (err) => (err ? reject(err) : resolve())))
    };
    const failure = (promise) =>
        promise.then(
            () => null,
            (err) => err
        );

    // the decision only depends on the platform, so it can be tested everywhere
    describe("on Windows", () => {
        beforeEach(() => {
            Utils.isWin = true;
        });

        const names = ["Icon\r", "a:b*c?.txt", 'd"e<f>g|.txt', "folder\n/sub?/file.txt", "normal.txt", "zz.txt"];
        const replaced = ["Icon_", "a_b_c_.txt", "d_e_f_g_.txt", "folder_/sub_/file.txt", "normal.txt", "zz.txt"];

        for (const [method, run] of Object.entries(extract)) {
            it(`${method} replaces them`, async () => {
                await run(list(names));
                expect(extracted()).to.eql([...replaced].sort());
                names.forEach((name, i) => expect(fs.readFileSync(path.join(target, replaced[i]), "utf8")).to.equal(name));
            });

            for (const [first, second] of [
                ["a?.txt", "a*.txt"],
                ["a_.txt", "a?.txt"],
                ["a?.txt", "a_.txt"],
                ["A_.txt", "a?.txt"],
                ["x?/a.txt", "x_/a.txt"]
            ]) {
                it(`${method} refuses ${first} and ${second} before writing anything`, async () => {
                    const err = await failure(run(list(["first.txt", first, second])));
                    expect(err)
                        .to.be.an("error")
                        .with.property("message")
                        .that.matches(/Duplicate entry name/);
                    expect(extracted()).to.eql([]);
                });
            }
        }

        it("extractEntryTo replaces them", () => {
            const zip = list(names);
            zip.extractEntryTo("Icon\r", target);
            zip.extractEntryTo("folder\n/sub?/file.txt", target, false);
            zip.extractEntryTo("folder\n/", target);
            zip.extractEntryTo("a:b*c?.txt", target, true, false, false, "chosen.txt");
            expect(extracted()).to.eql(["Icon_", "chosen.txt", "file.txt", "folder_/sub_/file.txt"]);
        });

        it("extractEntryTo refuses a folder with files that get the same name", () => {
            const zip = list(["folder/1.txt", "folder/a?.txt", "folder/a*.txt"]);
            for (const keepPath of [true, false]) expect(() => zip.extractEntryTo("folder/", target, keepPath)).to.throw(/Duplicate entry name/);
            expect(extracted()).to.eql([]);
        });

        it("nothing leaves the target folder", async () => {
            for (const name of ["C:\\evil.txt", "C:evil.txt", "..?/../../evil.txt", "\\\\?\\C:\\evil.txt", "..:/evil.txt"]) {
                await extract.extractAllTo(list([name]));
            }
            for (const name of extracted()) expect(name).to.match(/evil\.txt$/);
            expect(fs.readdirSync(path.dirname(target))).to.not.include("evil.txt");
        });

        it("the names in the archive stay the same", () => {
            const zip = list(names);
            zip.extractAllTo(target, true);
            expect(zip.getEntries().map((entry) => entry.entryName)).to.have.members(names);
            expect(zip.readAsText("Icon\r")).to.equal("Icon\r");
        });

        it("names stay the same with a custom file system", () => {
            const written = [];
            const custom = Object.assign({}, fs, {
                openSync: (file, ...args) => {
                    if (typeof args[0] === "number" && args[0] & fs.constants.O_CREAT) {
                        written.push(path.basename(file));
                        file = path.join(target, "replacement.txt");
                    }
                    return fs.openSync(file, ...args);
                },
                lstatSync: (file) => fs.lstatSync(path.basename(file) === "a?.txt" ? path.join(target, "missing") : file)
            });
            const zip = new Zip(craftZip([{ name: "a?.txt", content: "a", method: STORED }]), { fs: custom });
            zip.extractAllTo(target, true);
            expect(written).to.eql(["a?.txt"]);
        });
    });

    (isWin ? it.skip : it)("names stay the same on other systems", async () => {
        const names = ["Icon\r", "a:b*c?.txt", "a_b_c_.txt", 'd"e<f>g|.txt'];
        for (const run of Object.values(extract)) {
            await run(list(names));
            expect(extracted()).to.eql([...names].sort());
        }
    });
});
