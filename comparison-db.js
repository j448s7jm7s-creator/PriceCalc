import {transact} from './db.js';
import {copyComparison} from './comparisons.js';

export function documentLibrary(documentStore, folderStore, copyDocument, missingDocument) {
  const stores = [documentStore, folderStore];

  function read() {
    return transact(stores, 'readonly', transaction => {
      const documents = transaction.objectStore(documentStore).getAll();
      const folders = transaction.objectStore(folderStore).getAll();
      return () => ({documents: documents.result, folders: folders.result});
    });
  }

  // Mutations read the current document inside the same write transaction.
  function changeDocument(id, change, {copy = false, remove = false, create = false} = {}) {
    let failure;
    return transact(stores, 'readwrite', transaction => {
      const documents = transaction.objectStore(documentStore);
      const folders = transaction.objectStore(folderStore);
      const request = documents.get(id);
      let result;
      request.onsuccess = () => {
        const fail = message => {
          failure = new Error(message);
          transaction.abort();
        };
        if (!create && !request.result) {
          fail(missingDocument);
          return;
        }
        if (remove) {
          documents.delete(id);
          return;
        }
        try {
          result = change(request.result);
          result = {...result, updatedAt: new Date().toISOString()};
        } catch (error) {
          fail(error.message);
          return;
        }
        const write = () => {
          if (copy || create) documents.add(result);
          else documents.put(result);
        };
        if (result.folderId) {
          const folder = folders.get(result.folderId);
          folder.onsuccess = () => {
            if (!folder.result) fail('Избраната папка вече не съществува.');
            else write();
          };
        } else write();
      };
      return () => result;
    }).catch(error => { throw failure ?? error; });
  }

  function changeFolder({id, name, parentId, remove = false}) {
    let failure;
    return transact(stores, 'readwrite', transaction => {
      const folders = transaction.objectStore(folderStore);
      const documents = transaction.objectStore(documentStore);
      const request = folders.getAll();
      let result;
      request.onsuccess = () => {
        const all = new Map(request.result.map(folder => [folder.id, folder]));
        const folder = all.get(id);
        const fail = message => {
          failure = new Error(message);
          transaction.abort();
        };
        if ((id || remove) && !folder) {
          fail('Папката вече не съществува.');
          return;
        }
        if (remove) {
          for (const child of all.values()) {
            if (child.parentId === id) folders.put({...child, parentId: folder.parentId});
          }
          const items = documents.getAll();
          items.onsuccess = () => {
            for (const document of items.result) {
              if (document.folderId === id) documents.put({...document, folderId: folder.parentId});
            }
            folders.delete(id);
          };
          return;
        }
        let ancestor = parentId;
        while (ancestor) {
          if (ancestor === id || !all.has(ancestor)) {
            fail('Избери съществуваща папка извън тази папка и подпапките ѝ.');
            return;
          }
          ancestor = all.get(ancestor).parentId;
        }
        result = {id: id ?? crypto.randomUUID(), name, parentId: parentId ?? null};
        folders.put(result);
      };
      return () => result;
    }).catch(error => { throw failure ?? error; });
  }

  return {
    read, changeFolder,
    create: document => changeDocument(document.id, () => document, {create: true}),
    update: (id, change) => changeDocument(id, change),
    copy: id => changeDocument(id, copyDocument, {copy: true}),
    delete: id => changeDocument(id, null, {remove: true}),
  };
}

export const {read: readComparisons, create: createComparison, update: updateComparison,
  copy: duplicateComparison, delete: deleteComparison, changeFolder} =
  documentLibrary('comparisons', 'comparisonFolders', copyComparison, 'Сравнението вече не съществува.');
