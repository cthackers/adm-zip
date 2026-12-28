"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { collectCalls } = require("./helpers");

// Files encrypted with AES (WinZip format) were refused with "Wrong Password", also with
// the right one (issue #544). The archives were made with 7-Zip and libarchive, they have
// all key sizes and both versions of the format.

const long = "How much wood could a woodchuck chuck. ".repeat(60);
const archives = {
    "aes-7zip.zip": {
        "deflated128.txt": long,
        "deflated192.txt": long,
        "deflated256.txt": long,
        "empty.txt": "",
        "folder/long.txt": long,
        "stored128.txt": "short",
        "stored192.txt": "short",
        "stored256.txt": "short"
    },
    "aes-libarchive.zip": { "empty.txt": "", "folder/long.txt": long, "short.txt": "short" }
};

const load = (name) => fs.readFileSync(path.join(__dirname, "assets", name));
const files = (zip) => zip.getEntries().filter((entry) => !entry.isDirectory);
const read = (zip, pass) => files(zip).reduce((all, entry) => Object.assign(all, { [entry.entryName]: zip.readFile(entry, pass).toString() }), {});
const readAsync = (entry, pass) => collectCalls((cb) => entry.getDataAsync(cb, pass));

// changes a copy of the archive, position is where the central header of the file starts
function change(archive, name, edit) {
    const data = load(archive);
    const position = data.lastIndexOf(name) - 46;
    expect(data.readUInt32LE(position)).to.equal(0x02014b50);
    const local = data.readUInt32LE(position + 42);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    edit(data, { position, extra: data.indexOf(Buffer.from([0x01, 0x99, 7, 0]), position), start, end: start + data.readUInt32LE(position + 20) });
    return new Zip(data);
}

describe("files encrypted with AES", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-aes-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    for (const [archive, expected] of Object.entries(archives)) {
        describe(archive, () => {
            it("are read with the password", async () => {
                for (const pass of ["secret", Buffer.from("secret")]) {
                    const zip = new Zip(load(archive));
                    expect(read(zip, pass)).to.eql(expected);
                    expect(zip.test(pass)).to.equal(true);
                    for (const entry of files(zip)) {
                        const calls = await readAsync(entry, pass);
                        expect(calls).to.have.lengthOf(1);
                        expect(calls[0][1]).to.equal(undefined);
                        expect(calls[0][0].toString()).to.equal(expected[entry.entryName]);
                    }
                }
            });

            it("are not read without the right password", async () => {
                const zip = new Zip(load(archive));
                expect(zip.test("wrong")).to.equal(false);
                for (const entry of files(zip).filter(({ header }) => header.encrypted)) {
                    expect(() => entry.getData("wrong"), entry.entryName).to.throw(/Wrong Password/);
                    expect(() => entry.getData(), entry.entryName).to.throw(/Incompatible password parameter/);
                    const calls = await readAsync(entry, "wrong");
                    expect(calls).to.have.lengthOf(1);
                    expect(calls[0][1])
                        .to.be.an("error")
                        .with.property("message")
                        .that.matches(/Wrong Password/);
                }
            });

            const extract = {
                extractAllTo: async (zip, pass) => zip.extractAllTo(target, true, false, pass),
                extractAllToAsync: (zip, pass) => zip.extractAllToAsync(target, true, false, pass),
                "extractAllToAsync with a callback": (zip, pass) =>
                    new Promise((resolve, reject) => zip.extractAllToAsync(target, true, false, pass, (err) => (err ? reject(err) : resolve())))
            };
            for (const [method, run] of Object.entries(extract)) {
                it(`${method} extracts them`, async () => {
                    for (const pass of ["secret", Buffer.from("secret")]) {
                        await run(new Zip(load(archive)), pass);
                        for (const [name, content] of Object.entries(expected)) {
                            const file = path.join(target, name);
                            expect(fs.readFileSync(file, "utf8")).to.equal(content);
                            fs.unlinkSync(file);
                        }
                    }
                });

                it(`${method} reports a wrong password`, async () => {
                    const err = await run(new Zip(load(archive)), "wrong").then(
                        () => null,
                        (error) => error
                    );
                    expect(err)
                        .to.be.an("error")
                        .with.property("message")
                        .that.matches(/Wrong Password/);
                    expect(fs.existsSync(path.join(target, "folder", "long.txt"))).to.equal(false);
                });
            }

            it("extractEntryTo uses the password given to getEntries, also for folders", () => {
                const zip = new Zip(load(archive));
                zip.getEntries("secret");
                zip.extractEntryTo("folder/", target);
                zip.extractEntryTo("folder/long.txt", target, false);
                expect(fs.readFileSync(path.join(target, "folder", "long.txt"), "utf8")).to.equal(long);
                expect(fs.readFileSync(path.join(target, "long.txt"), "utf8")).to.equal(long);
            });

            it("stay encrypted when the archive is saved", async () => {
                const encrypted = (zip) =>
                    files(zip)
                        .filter(({ header }) => header.encrypted)
                        .map((entry) => entry.entryName);
                let zip = new Zip(load(archive));
                const before = encrypted(zip);
                zip.addFile("new.txt", Buffer.from("new"));
                for (const save of [() => zip.toBuffer(), () => zip.toBufferPromise(), () => zip.toBuffer()]) {
                    zip = new Zip(await save());
                    expect(encrypted(zip)).to.have.members(before);
                    expect(read(zip, "secret")).to.eql(Object.assign({ "new.txt": "new" }, expected));
                }
            });

            it("are saved as plain files with new content", async () => {
                for (const content of ["new content", ""]) {
                    for (const save of [(zip) => zip.toBuffer(), (zip) => zip.toBufferPromise()]) {
                        const zip = new Zip(load(archive));
                        for (const entry of files(zip)) {
                            entry.getData("secret"); // loads the local header
                            zip.updateFile(entry, Buffer.from(content));
                        }
                        const saved = await save(zip);
                        expect(saved.includes(Buffer.from([0x01, 0x99, 7, 0])), "AES field").to.equal(false);
                        const reopened = new Zip(saved);
                        for (const entry of files(reopened)) {
                            expect(entry.header.encrypted).to.equal(false);
                            expect(entry.getData().toString()).to.equal(content);
                        }
                    }
                }
            });
        });
    }

    describe("are refused", () => {
        const fails = async (zip, name, message) => {
            const entry = zip.getEntry(name);
            expect(() => entry.getData("secret")).to.throw(message);
            const calls = await readAsync(entry, "secret");
            expect(calls).to.have.lengthOf(1);
            expect(calls[0][1]).to.be.an("error").with.property("message").that.matches(message);
        };

        for (const [archive, name] of [
            ["aes-7zip.zip", "stored256.txt"],
            ["aes-7zip.zip", "deflated128.txt"],
            ["aes-libarchive.zip", "folder/long.txt"]
        ]) {
            it(`when ${name} of ${archive} was changed`, async () => {
                await fails(
                    change(archive, name, (data, { end }) => (data[end - 11] ^= 1)),
                    name,
                    /damaged/
                );
                await fails(
                    change(archive, name, (data, { end }) => (data[end - 1] ^= 1)),
                    name,
                    /damaged/
                );
            });
        }

        it("when the checksum is wrong, if the file has one", () =>
            fails(
                change("aes-libarchive.zip", "folder/long.txt", (data, { position }) => (data[position + 16] ^= 1)),
                "folder/long.txt",
                /CRC32 checksum failed "folder\/long.txt"/
            ));

        it("when the data is too short", () =>
            fails(
                change("aes-7zip.zip", "stored256.txt", (data, { position }) => data.writeUInt32LE(27, position + 20)),
                "stored256.txt",
                /damaged/
            ));

        it("when the AES field is missing or not valid", async () => {
            for (const edit of [
                (data, { extra }) => data.writeUInt16LE(0x9902, extra),
                (data, { extra }) => (data[extra + 4] = 3), // version
                (data, { extra }) => (data[extra + 6] = 0x42), // vendor
                (data, { extra }) => (data[extra + 8] = 0), // key size
                (data, { extra }) => (data[extra + 8] = 4)
            ]) {
                await fails(change("aes-7zip.zip", "stored256.txt", edit), "stored256.txt", /unsupported/);
            }
        });

        it("when the compression is not supported", () =>
            fails(
                change("aes-7zip.zip", "stored256.txt", (data, { extra }) => data.writeUInt16LE(14, extra + 9)),
                "stored256.txt",
                /unsupported compression method/
            ));

        it("when the headers were changed", async () => {
            // the authentication code covers only the data
            const edits = {
                "no data": (data, { position }) => data.writeUInt32LE(0, position + 20),
                "stored instead of deflated": (data, { extra }) => data.writeUInt16LE(0, extra + 9),
                "larger size": (data, { position }) => data.writeUInt32LE(long.length + 1, position + 24)
            };
            for (const edit of Object.values(edits)) {
                await fails(change("aes-7zip.zip", "deflated256.txt", edit), "deflated256.txt", /damaged|CRC32 checksum failed/);
            }
        });

        // option maxSize relies on the declared sizes
        it("when a file is larger than it declares", async () => {
            for (const name of ["stored256.txt", "deflated256.txt"]) {
                const zip = change("aes-7zip.zip", name, (data, { position }) => data.writeUInt32LE(1, position + 24));
                expect(() => zip.getEntry(name).getData("secret")).to.throw();
                const calls = await readAsync(zip.getEntry(name), "secret");
                expect(calls).to.have.lengthOf(1);
                expect(calls[0][1]).to.be.an("error");
            }
        });
    });

    it("option maxSize counts the size of the files", () => {
        const total = Object.values(archives["aes-7zip.zip"]).join("").length;
        expect(read(new Zip(load("aes-7zip.zip"), { maxSize: total }), "secret")).to.eql(archives["aes-7zip.zip"]);
        expect(() => new Zip(load("aes-7zip.zip"), { maxSize: total - 1 }).getEntries()).to.throw(/larger than the allowed/);
    });
});

describe("passwords of files with the old encryption", () => {
    const zip = () => new Zip(path.join(__dirname, "assets", "issue-471-infozip-encrypted.zip"));
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-password-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    it("work with extractAllTo and extractAllToAsync, as text and as Buffer", async () => {
        const text = zip().readFile("dummy.txt", "secret").toString();
        for (const pass of ["secret", Buffer.from("secret")]) {
            for (const method of ["extractAllTo", "extractAllToAsync"]) {
                await zip()[method](target, true, false, pass);
                expect(fs.readFileSync(path.join(target, "dummy.txt"), "utf8")).to.equal(text);
                fs.unlinkSync(path.join(target, "dummy.txt"));
            }
        }
    });
});
