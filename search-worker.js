import {SearchIndex} from './search-index.js';

let index;
self.onmessage = ({data}) => {
  try {
    if (data.type === 'index') {
      index = new SearchIndex(data.articles, data.catalogs);
      self.postMessage({type: 'ready'});
    } else {
      self.postMessage({type: 'result', task: data.task, result: index.search(data.options)});
    }
  } catch (error) {
    self.postMessage({type: 'error', task: data.task, message: error.message});
  }
};
