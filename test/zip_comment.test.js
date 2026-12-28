"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

describe("comments", () => {
    const create = () => {
        const zip = new Zip();
        zip.addFile("a.txt", Buffer.from("content"));
        return zip;
    };

    const accessors = {
        addZipComment: { set: (zip, comment) => zip.addZipComment(comment), get: (zip) => zip.getZipComment() },
        addZipEntryComment: { set: (zip, comment) => zip.addZipEntryComment("a.txt", comment), get: (zip) => zip.getZipEntryComment("a.txt") }
    };

    for (const [method, { set, get }] of Object.entries(accessors)) {
        describe(method, () => {
            const comments = { ASCII: "hello", "non-ASCII": "čšž 日本", empty: "", "the longest possible": "x".repeat(0xffff) };

            for (const [name, comment] of Object.entries(comments)) {
                it(`saves a comment: ${name}`, async () => {
                    const zip = create();
                    set(zip, comment);
                    expect(get(zip)).to.equal(comment);
                    for (const saved of [zip.toBuffer(), await zip.toBufferPromise()]) {
                        expect(get(new Zip(saved))).to.equal(comment);
                        expect(new Zip(saved).readAsText("a.txt")).to.equal("content");
                    }
                });
            }

            it("replaces and removes a comment", () => {
                let zip = create();
                for (const comment of ["a long comment", "short", ""]) {
                    set(zip, comment);
                    zip = new Zip(zip.toBuffer());
                    expect(get(zip)).to.equal(comment);
                }
            });

            // the limit is in bytes
            for (const comment of ["x".repeat(0x10000), "č".repeat(40000)]) {
                it(`refuses ${comment.length} characters that need ${Buffer.byteLength(comment)} bytes and keeps the old comment`, () => {
                    const zip = create();
                    set(zip, "old");
                    expect(() => set(zip, comment)).to.throw(/Comment is too long/);
                    expect(get(zip)).to.equal("old");
                    expect(get(new Zip(zip.toBuffer()))).to.equal("old");
                });
            }
        });
    }
});
