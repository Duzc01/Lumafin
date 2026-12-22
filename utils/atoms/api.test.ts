describe("the synchronous launch session", () => {
  it.each([
    ["private-user", false],
    ["public-user", true],
  ])(
    "only exposes a public account on the saved server (%s)",
    (userId, visible) => {
      jest.isolateModules(() => {
        const { storage } =
          require("@/utils/mmkv") as typeof import("@/utils/mmkv");
        const server = "https://jellyfin.example.com";
        storage.set("serverUrl", server);
        storage.set("token", "saved-token");
        storage.set("user", JSON.stringify({ Id: userId }));
        storage.set(
          "previousServers",
          JSON.stringify([
            {
              address: server,
              accounts: [
                { userId: "private-user", isPrivate: true },
                { userId: "public-user" },
              ],
            },
          ]),
        );

        const { apiAtom, userAtom } =
          require("./api") as typeof import("./api");
        const { createStore } = require("jotai") as typeof import("jotai");
        const store = createStore();
        expect(store.get(apiAtom)?.basePath).toBe(visible ? server : undefined);
        expect(store.get(userAtom)?.Id).toBe(visible ? userId : undefined);
      });
    },
  );
});
