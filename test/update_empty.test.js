"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// Replacing the content of a file with nothing was ignored for entries read from an
// archive: the old content was still returned and saved. A compressed entry could not
// be read anymore either, as it was marked as stored.

const SECRET = "SECRET-DATA";

describe("replacing the content of a file with nothing", () => {
    const sources = {
        "stored entry": () => new Zip(craftZip([{ name: "a.txt", content: SECRET, method: STORED }])),
        "compressed entry": () => new Zip(craftZip([{ name: "a.txt", content: SECRET, method: DEFLATED }])),
        "new entry": () => {
            const zip = new Zip();
            zip.addFile("a.txt", Buffer.from(SECRET));
            return zip;
        }
    };
    const updates = {
        "updateFile with a buffer": (zip) => zip.updateFile("a.txt", Buffer.alloc(0)),
        "updateFile with a string": (zip) => zip.updateFile("a.txt", ""),
        addFile: (zip) => zip.addFile("a.txt", Buffer.alloc(0))
    };
    const saves = { toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() };

    for (const [source, open] of Object.entries(sources)) {
        for (const [update, run] of Object.entries(updates)) {
            it(`${source}, ${update}`, async () => {
                for (const save of Object.values(saves)) {
                    const zip = open();
                    run(zip);
                    expect(zip.readAsText("a.txt")).to.equal("");
                    await new Promise((resolve) =>
                        zip.readFileAsync("a.txt", (data, err) => {
                            expect(err).to.equal(undefined);
                            expect(data).to.have.lengthOf(0);
                            resolve();
                        })
                    );

                    const saved = await save(zip);
                    // STORED content would be visible as is
                    expect(saved.includes(SECRET)).to.equal(false);
                    const entry = new Zip(saved).getEntry("a.txt");
                    expect(entry.getData()).to.have.lengthOf(0);
                    const { size, compressedSize, crc, method } = entry.header;
                    expect({ size, compressedSize, crc, method }).to.eql({ size: 0, compressedSize: 0, crc: 0, method: STORED });
                }
            });
        }
    }

    it("the file can be filled again", () => {
        const zip = sources["compressed entry"]();
        zip.updateFile("a.txt", Buffer.alloc(0));
        zip.updateFile("a.txt", Buffer.from("new"));
        expect(new Zip(zip.toBuffer()).readAsText("a.txt")).to.equal("new");
    });
});
