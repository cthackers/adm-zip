"use strict";

const { expect } = require("chai");
const nodeFs = require("fs");
const os = require("os");
const pth = require("path");
const Zip = require("../adm-zip");

// Saving a zip wrote nothing when the file got the descriptor 0, which is free when stdin
// is closed, and lost the rest of the data when the system wrote only a part of it. An
// empty or incomplete file was left, in some cases without an error.

describe("saving a zip to a file", () => {
    let folder;
    beforeEach(() => (folder = nodeFs.mkdtempSync(pth.join(os.tmpdir(), "adm-zip-save-"))));
    afterEach(() => nodeFs.rmSync(folder, { recursive: true, force: true }));

    // file system where opened files have the descriptor 0
    function descriptorZero() {
        let real;
        const open = (fd) => {
            real = fd;
            return 0;
        };
        return Object.assign({}, nodeFs, {
            openSync: (...args) => open(nodeFs.openSync(...args)),
            writeSync: (fd, ...args) => nodeFs.writeSync(real, ...args),
            closeSync: () => nodeFs.closeSync(real),
            open: (path, flags, mode, callback) => nodeFs.open(path, flags, mode, (err, fd) => (err ? callback(err) : callback(null, open(fd)))),
            write: (fd, ...args) => nodeFs.write(real, ...args),
            close: (fd, callback) => nodeFs.close(real, callback)
        });
    }

    // file system that writes at most 50 bytes at once
    function partialWrites() {
        return Object.assign({}, nodeFs, {
            writeSync: (fd, data, offset, length, position) => nodeFs.writeSync(fd, data, offset, Math.min(length, 50), position),
            write: (fd, data, offset, length, position, callback) => nodeFs.write(fd, data, offset, Math.min(length, 50), position, callback)
        });
    }

    // file system where the second write fails
    function failingWrites() {
        let count = 0;
        const error = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
        const partial = partialWrites();
        return Object.assign({}, partial, {
            writeSync: (...args) => {
                if (++count === 2) throw error();
                return partial.writeSync(...args);
            },
            write: (...args) => (++count === 2 ? args[5](error()) : partial.write(...args))
        });
    }

    const saves = {
        writeZip: async (zip, file) => zip.writeZip(file),
        writeZipPromise: (zip, file) => zip.writeZipPromise(file)
    };

    function create(fs) {
        const zip = new Zip({ fs });
        for (let i = 0; i < 5; i++) zip.addFile(`file${i}.txt`, Buffer.from(`content ${i}`));
        return zip;
    }

    for (const [name, save] of Object.entries(saves)) {
        for (const [type, fs] of Object.entries({ "descriptor 0": descriptorZero, "partial writes": partialWrites })) {
            it(`${name}, ${type}`, async () => {
                const file = pth.join(folder, "test.zip");
                // new file and existing file
                for (let i = 0; i < 2; i++) {
                    const zip = create(fs());
                    await save(zip, file);
                    expect(nodeFs.readFileSync(file)).to.eql(zip.toBuffer());
                }
                expect(new Zip(file).readAsText("file4.txt")).to.equal("content 4");
            });
        }

        it(`${name} reports a failed write`, async () => {
            let error;
            await save(create(failingWrites()), pth.join(folder, "test.zip")).catch((err) => (error = err));
            expect(String(error)).to.match(/ENOSPC|Wasn't able to write zip file/);
        });
    }
});
