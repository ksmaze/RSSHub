import type { Route } from '@/types';
import { ViewType } from '@/types';

import { getArticle, getSpecialArticleList, parseSpecialArticleList } from './utils';

const topicId = '2';
const title = '动图';

export const route: Route = {
    path: '/dongtu',
    categories: ['game'],
    view: ViewType.Pictures,
    example: '/ali213/dongtu',
    parameters: {},
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    name: title,
    maintainers: ['ksmaze'],
    handler,
};

async function handler() {
    const list = parseSpecialArticleList(await getSpecialArticleList(topicId));
    const item = await Promise.all(list.map((article) => getArticle(article)));

    return {
        title: `游侠网 - ${title}`,
        link: 'https://www.ali213.net/news/',
        item,
    };
}
