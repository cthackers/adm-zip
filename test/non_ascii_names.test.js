"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");

// addLocalFolderAsync removed all characters outside of ASCII from the names. Files whose
// names were the same after that replaced each other in the archive (issue #600).

describe("files with non-ASCII names", () => {
    const names = ["cafe.txt", "café.txt", "Привет.txt", "中国.txt", "日本.txt", "😀.txt", "папка/файл.txt"];
    let base, folder;

    beforeEach(() => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-names-"));
        folder = path.join(base, "folder");
        fs.mkdirSync(path.join(folder, "папка"), { recursive: true });
        for (const name of names) fs.writeFileSync(path.join(folder, name), name);
    });

    afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

    // some filesystems return names in another Unicode form than they were created with
    const contents = (zip) =>
        zip
            .getEntries()
            .filter((entry) => !entry.isDirectory)
            .map((entry) => [entry.entryName.normalize("NFC"), zip.readAsText(entry)]);
    const expected = (prefix = "") => names.map((name) => [prefix + name, name]);

    const addFolder = {
        addLocalFolder: async (zip, zipPath, filter) => zip.addLocalFolder(folder, zipPath, filter),
        addLocalFolderAsync: (zip, zipPath, filter) =>
            new Promise((resolve, reject) => zip.addLocalFolderAsync(folder, (done, err) => (err ? reject(err) : resolve(done)), zipPath, filter)),
        addLocalFolderAsync2: (zip, zipPath, filter) =>
            new Promise((resolve, reject) => zip.addLocalFolderAsync2({ localPath: folder, zipPath, filter }, (err, done) => (err ? reject(err) : resolve(done)))),
        addLocalFolderPromise: (zip, zipPath, filter) => zip.addLocalFolderPromise(folder, { zipPath, filter })
    };

    for (const [method, add] of Object.entries(addFolder)) {
        it(`${method} adds all of them under their own name`, async () => {
            const zip = new Zip();
            await add(zip);
            expect(contents(zip)).to.have.deep.members(expected());
            expect(contents(new Zip(zip.toBuffer()))).to.have.deep.members(expected());
        });

        it(`${method} keeps them in a folder with such a name`, async () => {
            const zip = new Zip();
            await add(zip, "données");
            expect(contents(zip)).to.have.deep.members(expected("données/"));
        });

        it(`${method} passes the real name to the filter`, async () => {
            const zip = new Zip();
            await add(zip, "", (name) => name.normalize("NFC") === "日本.txt");
            expect(contents(zip)).to.eql([["日本.txt", "日本.txt"]]);
        });
    }

    it("extracts them under the same names", async () => {
        const zip = new Zip();
        await addFolder.addLocalFolderAsync(zip);
        const archive = new Zip(zip.toBuffer());
        archive.extractAllTo(path.join(base, "sync"));
        await archive.extractAllToAsync(path.join(base, "async"));
        for (const name of names) {
            expect(fs.readFileSync(path.join(base, "sync", name), "utf8")).to.equal(name);
            expect(fs.readFileSync(path.join(base, "async", name), "utf8")).to.equal(name);
        }
    });
});
