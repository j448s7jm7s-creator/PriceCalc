import {projectArticles, SearchIndex} from './search-index.js';

let index;
let articles;
let catalogs;
self.onmessage = ({data}) => {
  try {
    switch (data.type) {
      case 'index-start':
        articles = [];
        catalogs = data.catalogs;
        break;
      case 'index-chunk':
        articles.push(...data.articles);
        break;
      case 'index-finish':
        index = new SearchIndex(projectArticles(articles, catalogs), catalogs);
        articles = catalogs = undefined;
        self.postMessage({type: 'ready'});
        break;
      case 'query':
        self.postMessage({type: 'result', task: data.task, result: index.search(data.options)});
        break;
    }
  } catch (error) {
    self.postMessage({type: 'error', task: data.task, message: error.message});
  }
};
