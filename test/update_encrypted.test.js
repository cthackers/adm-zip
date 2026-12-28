"use strict";

const { expect } = require("chai");
const path = require("path");
const Zip = require("../adm-zip");

// adm-zip cannot encrypt, so new content of an encrypted entry is saved as plain data.
// The entry was still marked as encrypted, which made the new content unreadable.

describe("replacing the content of an encrypted entry", () => {
    const open = () => new Zip(path.join(__dirname, "assets", "issue-471-infozip-encrypted.zip"));
    const updates = {
        updateFile: (zip, content) => zip.updateFile("dummy.txt", Buffer.from(content)),
        addFile: (zip, content) => zip.addFile("dummy.txt", Buffer.from(content))
    };

    for (const [name, update] of Object.entries(updates)) {
        for (const content of ["new content", ""]) {
            it(`${name} with ${JSON.stringify(content)} saves a readable entry`, async () => {
                for (const save of [(zip) => zip.toBuffer(), (zip) => zip.toBufferPromise()]) {
                    const zip = open();
                    update(zip, content);
                    const saved = await save(zip);
                    const reopened = new Zip(saved);
                    expect(reopened.getEntry("dummy.txt").header.encrypted).to.equal(false);
                    expect(reopened.readAsText("dummy.txt")).to.equal(content);
                    // general purpose flags of the local header
                    expect(saved.readUInt16LE(6) & 1).to.equal(0);
                }
            });
        }
    }

    it("entries that were not changed stay encrypted", () => {
        const zip = open();
        zip.addFile("other.txt", Buffer.from("other"));
        const entry = new Zip(zip.toBuffer()).getEntry("dummy.txt");
        expect(entry.header.encrypted).to.equal(true);
        expect(() => entry.getData()).to.throw(/password/);
    });
});
