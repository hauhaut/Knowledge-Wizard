// The record "secrets" of the store "secrets" in the database "knowledge-wizard-secrets" (history.js), read with IndexedDB itself
// rather than with the code under test: undefined when there is none. A database that does not exist yet stays that way (its
// creation is cancelled). It runs in a page or worker as page.evaluate(storedSecrets), or in node with fake-indexeddb's factory
// (tests/unit/loader.cjs).
function storedSecrets(idb = indexedDB) {
  return new Promise((resolve, reject) => {
    const open = idb.open("knowledge-wizard-secrets");
    open.onupgradeneeded = () => open.transaction.abort();
    open.onerror = () => open.error.name === "AbortError" ? resolve(undefined) : reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction("secrets").objectStore("secrets").get("secrets");
      get.onsuccess = () => { open.result.close(); resolve(get.result); };
      get.onerror = () => reject(get.error);
    };
  });
}

module.exports = { storedSecrets };
