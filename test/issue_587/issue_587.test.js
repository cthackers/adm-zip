const { expect } = require("chai");
const Zip = require("../../adm-zip");
const Utils = require("../../util");

function storedZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const [name, value] of entries) {
        const filename = Buffer.from(name);
        const data = Buffer.from(value);
        const crc = Utils.crc32(data);

        const local = Buffer.alloc(30 + filename.length + data.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(filename.length, 26);
        local.writeUInt16LE(0, 28);
        filename.copy(local, 30);
        data.copy(local, 30 + filename.length);
        locals.push(local);

        const central = Buffer.alloc(46 + filename.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(filename.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        filename.copy(central, 46);
        centrals.push(central);
        offset += local.length;
    }

    const centralDirectory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, centralDirectory, end]);
}

describe("CVE-2026-116137", () => {
    for (const [first, second] of [
        ["./hello.txt", "hello.txt"],
        ["folder/../hello.txt", "hello.txt"],
        ["folder\\..\\hello.txt", "hello.txt"],
        ["folder/", "folder"],
        ["folder", "folder/"]
    ]) {
        it(`rejects canonical duplicate entries ${JSON.stringify(first)} and ${JSON.stringify(second)}`, () => {
            const archive = storedZip([
                [first, "trusted"],
                [second, "malicious"]
            ]);

            expect(() => new Zip(archive).getEntries()).to.throw(/Duplicate entry name/);
        });
    }

    it("retains entries that extract to distinct canonical paths", () => {
        const archive = storedZip([
            ["folder/hello.txt", "one"],
            ["other/hello.txt", "two"]
        ]);

        expect(new Zip(archive).getEntries()).to.have.length(2);
    });
});
