"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

describe("deleting entries", () => {
    const ALL = ["a.txt", "dir/", "dir/sub/y.txt", "dir/x.txt", "dir2/z.txt", "dirt.txt"];

    const create = () => {
        const zip = new Zip();
        for (const name of ALL) zip.addFile(name, Buffer.from(name.endsWith("/") ? "" : name));
        return zip;
    };
    const sources = {
        "a new archive": create,
        "an archive that was read": () => new Zip(create().toBuffer())
    };
    const names = (zip) =>
        zip
            .getEntries()
            .map((entry) => entry.entryName)
            .sort();

    // the archive has to be right before and after it is saved
    const expectLeft = (zip, ...expected) => {
        expect(names(zip)).to.eql(expected);
        expect(zip.getEntryCount()).to.equal(expected.length);
        const saved = new Zip(zip.toBuffer());
        expect(names(saved)).to.eql(expected);
        for (const name of expected.filter((name) => !name.endsWith("/"))) expect(saved.readAsText(name)).to.equal(name);
    };

    for (const [source, open] of Object.entries(sources)) {
        describe(`from ${source}`, () => {
            for (const method of ["deleteFile", "deleteEntry"]) {
                it(`${method} deletes a file`, () => {
                    const zip = open();
                    zip[method]("dir/x.txt");
                    expect(zip.getEntry("dir/x.txt")).to.equal(null);
                    expectLeft(zip, "a.txt", "dir/", "dir/sub/y.txt", "dir2/z.txt", "dirt.txt");
                });

                it(`${method} accepts an entry`, () => {
                    const zip = open();
                    zip[method](zip.getEntry("a.txt"));
                    expectLeft(zip, ...ALL.slice(1));
                });

                it(`${method} ignores names that don't exist`, () => {
                    const zip = open();
                    for (const name of ["missing.txt", "missing/", "", null, undefined]) zip[method](name);
                    expectLeft(zip, ...ALL);
                });

                it(`${method} can delete everything in a loop`, () => {
                    const zip = open();
                    for (const entry of zip.getEntries()) zip[method](entry);
                    expectLeft(zip);
                });

                it(`${method} allows to add the file again`, () => {
                    const zip = open();
                    zip[method]("a.txt");
                    zip.addFile("a.txt", Buffer.from("new content"));
                    expect(names(zip)).to.eql(ALL);
                    expect(new Zip(zip.toBuffer()).readAsText("a.txt")).to.equal("new content");
                });
            }

            it("deleteFile deletes a folder with its content, not names that start the same", () => {
                const zip = open();
                zip.deleteFile("dir/");
                expectLeft(zip, "a.txt", "dir2/z.txt", "dirt.txt");
            });

            it("deleteFile without subfolders and deleteEntry keep the content of a folder", () => {
                for (const remove of [(zip) => zip.deleteFile("dir/", false), (zip) => zip.deleteEntry("dir/")]) {
                    const zip = open();
                    remove(zip);
                    expectLeft(zip, ...ALL.filter((name) => name !== "dir/"));
                }
            });
        });
    }
});
