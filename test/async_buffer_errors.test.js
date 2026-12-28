"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, craftZip } = require("./helpers");

// Saving an archive asynchronously could crash the process or report both success and
// failure:
// - once an edited entry had been compressed on a later tick, an error in any following
//   entry was thrown where nothing could catch it
// - untouched entries were read twice, the second time from their new position in the
//   output, so even valid archives failed after onSuccess had been called
// - untouched entries call back synchronously and each one added stack frames, so large
//   archives overflowed the stack

const files = (count) => Array.from({ length: count }, (_, i) => ({ name: `f${i}.txt`, content: `hello ${i}`, method: STORED }));

// Records the callbacks in order, leaving time for one that fires late or twice.
function save(zip) {
    return new Promise((resolve) => {
        const calls = [];
        const record = (type) => (value) => {
            calls.push({ type, value });
            if (calls.length === 1) setTimeout(() => resolve(calls), 50);
        };
        zip.toBuffer(record("success"), record("fail"));
    });
}

function expectSaved(calls, expected) {
    expect(calls.map((c) => c.type)).to.eql(["success"]);
    const saved = new Zip(calls[0].value);
    const content = Object.fromEntries(saved.getEntries().map((e) => [e.entryName, e.getData().toString()]));
    expect(content).to.eql(Object.fromEntries(expected.map((f) => [f.name, f.content])));
}

function expectFailed(calls, error) {
    expect(calls.map((c) => c.type)).to.eql(["fail"]);
    expect(calls[0].value).to.be.an("error").with.property("message").that.matches(error);
}

describe("saving an archive asynchronously", () => {
    describe("entry with an invalid local header offset", () => {
        const broken = () => new Zip(craftZip([...files(2), { name: "z.txt", content: "z", method: STORED, offset: 0x7fffffff }]));
        const edited = () => {
            const zip = broken();
            zip.updateFile("f0.txt", Buffer.from("edited"));
            return zip;
        };

        it("toBuffer calls onFail once when no entry was edited", async () => {
            expectFailed(await save(broken()), /Invalid LOC header/);
        });

        it("toBuffer calls onFail once after an edited entry", async () => {
            expectFailed(await save(edited()), /Invalid LOC header/);
        });

        it("does not call onFail again when onFail itself throws", () => {
            let count = 0;
            const onFail = () => {
                count++;
                throw new Error("from onFail");
            };
            expect(() => broken().toBuffer(() => {}, onFail)).to.throw("from onFail");
            expect(count).to.equal(1);
        });

        it("toBufferPromise rejects after an edited entry", async () => {
            const err = await edited()
                .toBufferPromise()
                .then(
                    () => null,
                    (e) => e
                );
            expect(err)
                .to.be.an("error")
                .with.property("message")
                .that.matches(/Invalid LOC header/);
        });
    });

    // f10.txt is stored after f2.txt but sorts before it, so entries move when saved
    describe("valid archive whose entries change position", () => {
        it("calls only onSuccess when no entry was edited", async () => {
            const list = files(20);
            expectSaved(await save(new Zip(craftZip(list))), list);
        });

        it("calls only onSuccess when entries were edited and added", async () => {
            const list = files(20);
            const zip = new Zip(craftZip(list));
            for (const i of [0, 7, 19]) {
                list[i].content = `edited ${i}`;
                zip.updateFile(list[i].name, Buffer.from(list[i].content));
            }
            list.push({ name: "added.txt", content: "added" });
            zip.addFile("added.txt", Buffer.from("added"));
            expectSaved(await save(zip), list);
        });

        it("produces the same bytes as the sync version", async () => {
            const source = craftZip(files(20));
            const calls = await save(new Zip(source));
            expect(calls[0].value.equals(new Zip(source).toBuffer())).to.equal(true);
        });
    });

    it("does not overflow the stack on an archive with many entries", async function () {
        this.timeout(20000);
        const list = files(20000);
        const calls = await save(new Zip(craftZip(list)));
        expect(calls.map((c) => c.type)).to.eql(["success"]);
        const saved = new Zip(calls[0].value);
        expect(saved.getEntryCount()).to.equal(list.length);
        expect(saved.readAsText("f19999.txt")).to.equal("hello 19999");
    });

    it("saves an empty archive", async () => {
        expectSaved(await save(new Zip()), []);
    });

    it("reports the start and end of every entry in order", async () => {
        const zip = new Zip(craftZip(files(3)));
        zip.updateFile("f1.txt", Buffer.from("edited"));
        const events = [];
        await new Promise((resolve, reject) =>
            zip.toBuffer(
                resolve,
                reject,
                (name) => events.push("start " + name),
                (name) => events.push("end " + name)
            )
        );
        expect(events).to.eql(["start f0.txt", "end f0.txt", "start f1.txt", "end f1.txt", "start f2.txt", "end f2.txt"]);
    });
});
