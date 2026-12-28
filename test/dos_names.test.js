"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const iconv = require("iconv-lite");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// Names that are not marked as UTF-8 are in the DOS encoding (code page 437), which old
// Windows tools still write. They were read as UTF-8, where different names became the
// same, and marked as UTF-8 when saving.

const LOCAL = Buffer.from("PK\x03\x04");
const CENTRAL = Buffer.from("PK\x01\x02");
const UTF8_FLAG = 0x800;

const dos = (text) => iconv.encode(text, "cp437");
const names = (zip) => zip.getEntries().map((entry) => entry.entryName);
const flags = (data) => [data.readUInt16LE(data.indexOf(LOCAL) + 6), data.readUInt16LE(data.indexOf(CENTRAL) + 8)].map((flag) => flag & UTF8_FLAG);

function withComment(archive, comment) {
    const end = archive.length - 22;
    const data = Buffer.concat([archive.slice(0, end), comment, archive.slice(end)]);
    data.writeUInt16LE(comment.length, data.indexOf(CENTRAL) + 32);
    data.writeUInt32LE(data.readUInt32LE(end + comment.length + 12) + comment.length, end + comment.length + 12);
    return data;
}

describe("names in the DOS encoding", () => {
    const expected = ["cafè.txt", "café.txt", "Übung/größe ½.txt"];
    const archive = craftZip(expected.map((name) => ({ name: dos(name), content: name, method: DEFLATED })));

    it("are read correctly", () => {
        const zip = new Zip(archive);
        expect(names(zip)).to.have.members(expected);
        for (const name of expected) {
            expect(zip.readAsText(name)).to.equal(name);
            expect(zip.getEntry(name).name).to.equal(path.posix.basename(name));
            expect(zip.getEntry(name).rawEntryName.equals(dos(name))).to.equal(true);
            expect(zip.getEntry(name).efs).to.equal(false);
        }
    });

    it("every character is decoded", () => {
        const all = Buffer.from(Array.from({ length: 128 }, (_, i) => i + 128));
        expect(names(new Zip(craftZip([{ name: all, content: "", method: STORED }])))).to.eql([iconv.decode(all, "cp437")]);
    });

    it("are extracted under the right name", async () => {
        const target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-dos-"));
        try {
            new Zip(archive).extractAllTo(path.join(target, "sync"));
            await new Zip(archive).extractAllToAsync(path.join(target, "async"));
            for (const name of expected) {
                expect(fs.readFileSync(path.join(target, "sync", name), "utf8")).to.equal(name);
                expect(fs.readFileSync(path.join(target, "async", name), "utf8")).to.equal(name);
            }
        } finally {
            fs.rmSync(target, { recursive: true, force: true });
        }
    });

    for (const [method, save] of Object.entries({ toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() })) {
        it(`${method} keeps them as they are, next to added names`, async () => {
            let zip = new Zip(archive);
            for (let i = 0; i < 3; i++) {
                zip.addFile(`日本${i}.txt`, Buffer.from("added"));
                const saved = await save(zip);
                const all = [...expected, ...Array.from({ length: i + 1 }, (_, n) => `日本${n}.txt`)];
                expect(names(zip)).to.have.members(all);
                zip = new Zip(saved);
                expect(names(zip)).to.have.members(all);
                for (const name of expected) {
                    expect(zip.getEntry(name).rawEntryName.equals(dos(name))).to.equal(true);
                    expect(zip.getEntry(name).header.flags_efs).to.equal(false);
                    expect(zip.readAsText(name)).to.equal(name);
                }
                expect(zip.getEntry("日本0.txt").header.flags_efs).to.equal(true);
            }
        });
    }

    it("comments are read and kept as well", () => {
        const zip = new Zip(withComment(craftZip([{ name: "a.txt", content: "a", method: STORED }]), dos("für später")));
        expect(zip.getEntry("a.txt").comment).to.equal("für später");
        const saved = zip.toBuffer();
        expect(flags(saved)).to.eql([0, 0]);
        expect(new Zip(saved).getEntry("a.txt").comment).to.equal("für später");
    });

    it("name and comment are both saved as UTF-8 when one of them is changed", () => {
        const single = withComment(craftZip([{ name: dos("café.txt"), content: "a", method: STORED }]), dos("für später"));
        const changes = {
            comment: (entry) => (entry.comment = "日本"),
            name: (entry) => (entry.entryName = "日本.txt")
        };
        for (const [changed, change] of Object.entries(changes)) {
            const zip = new Zip(single);
            change(zip.getEntries()[0]);
            const saved = zip.toBuffer();
            expect(flags(saved)).to.eql([UTF8_FLAG, UTF8_FLAG]);
            const entry = new Zip(saved).getEntries()[0];
            expect(entry.entryName).to.equal(changed === "name" ? "日本.txt" : "café.txt");
            expect(entry.comment).to.equal(changed === "comment" ? "日本" : "für später");
        }
    });

    it("UTF-8 names that are not marked are still read as UTF-8", () => {
        const utf8 = ["日本.txt", "café.txt", "\ufffd.txt"];
        const zip = new Zip(craftZip(utf8.map((name) => ({ name, content: name, method: STORED }))));
        expect(names(zip)).to.have.members(utf8);
        expect(names(new Zip(zip.toBuffer()))).to.have.members(utf8);
    });

    it("invalid names that are marked as UTF-8 are not read as DOS names", () => {
        const data = Buffer.from(archive);
        data.writeUInt16LE(UTF8_FLAG, data.indexOf(CENTRAL) + 8);
        expect(names(new Zip(data))).to.include("caf\ufffd.txt");
    });

    it("a custom decoder still decides itself", () => {
        const decoder = { encode: (text) => iconv.encode(text, "gbk"), decode: (data) => iconv.decode(data, "gbk") };
        const data = craftZip([{ name: iconv.encode("中文.txt", "gbk"), content: "a", method: STORED }]);
        const zip = new Zip(data, { decoder });
        expect(names(zip)).to.eql(["中文.txt"]);
        expect(names(new Zip(zip.toBuffer(), { decoder }))).to.eql(["中文.txt"]);
    });

    it("names in other encodings do not become the same", () => {
        const gbk = ["中文.txt", "日本.txt"].map((name) => iconv.encode(name, "gbk"));
        const entries = new Zip(craftZip(gbk.map((name) => ({ name, content: "a", method: STORED })))).getEntries();
        expect(entries.map((entry) => iconv.decode(entry.rawEntryName, "gbk"))).to.have.members(["中文.txt", "日本.txt"]);
    });
});
