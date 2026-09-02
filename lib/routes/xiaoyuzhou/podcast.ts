import { load } from 'cheerio';

import { config } from '@/config';
import type { DataItem, Route } from '@/types';
import { ViewType } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { parseDate } from '@/utils/parse-date';

export const route: Route = {
    path: '/podcast/:id',
    categories: ['multimedia'],
    view: ViewType.Audios,
    example: '/xiaoyuzhou/podcast/6021f949a789fca4eff4492c',
    parameters: { id: '播客 id 或单集 id，可以在小宇宙播客的 URL 中找到' },
    features: {
        requireConfig: [
            {
                name: 'XIAOYUZHOU_TOKEN',
                optional: true,
                description: '小宇宙 refresh token',
            },
            {
                name: 'XIAOYUZHOU_ID',
                optional: true,
                description: '与小宇宙 refresh token 配对的 device id',
            },
        ],
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['xiaoyuzhoufm.com/podcast/:id', 'xiaoyuzhoufm.com/episode/:id'],
        },
    ],
    name: '播客',
    maintainers: ['hondajojo', 'jtsang4', 'pseudoyu', 'cscnk52'],
    handler,
    url: 'xiaoyuzhoufm.com/',
};

const baseUrl = 'https://www.xiaoyuzhoufm.com';
const apiBaseUrl = 'https://api.xiaoyuzhoufm.com';
const refreshTokenCacheKey = 'XIAOYUZHOU_TOKEN';
const accessTokenCacheKey = 'XIAOYUZHOU_ACCESS_TOKEN';
const refreshTokenCacheExpire = 60 * 24 * 60 * 60;
const accessTokenCacheExpire = 2 * 60 * 60;
const accessTokenExpire = accessTokenCacheExpire * 1000;

let refreshedAccessToken: { value: string; expiresAt: number } | undefined;
let refreshPromise: Promise<string | undefined> | undefined;

const isPaidEpisode = (episode) => episode.payType === 'PAY_EPISODE' || episode.isPrivateMedia || Boolean(episode.product);

const isEpisodeOwned = (episode) => !isPaidEpisode(episode) || Boolean(episode.isOwned);

const decorateTitle = (episode) => {
    if (!isPaidEpisode(episode)) {
        return episode.title;
    }
    return `${episode.title}${isEpisodeOwned(episode) ? '[已付]' : '[付费]'}`;
};

const getEnclosureUrl = (episode) => {
    if (isPaidEpisode(episode) && !isEpisodeOwned(episode)) {
        return episode.trial?.segment || episode.enclosure?.url;
    }
    return episode.media?.source?.url || episode.enclosure?.url;
};

const getAuthHeaders = (accessToken: string) => {
    const headers: Record<string, string> = {
        'x-jike-access-token': accessToken,
    };
    if (config.xiaoyuzhou.device_id) {
        headers['x-jike-device-id'] = config.xiaoyuzhou.device_id;
    }
    return headers;
};

async function getAccessToken() {
    if (refreshedAccessToken && refreshedAccessToken.expiresAt > Date.now()) {
        return refreshedAccessToken.value;
    }

    const cachedAccessToken = await cache.get(accessTokenCacheKey);
    if (cachedAccessToken) {
        refreshedAccessToken = {
            value: cachedAccessToken,
            expiresAt: Date.now() + accessTokenExpire,
        };
        return cachedAccessToken;
    }

    return refreshAccessToken();
}

async function refreshAccessToken() {
    const refreshToken = (await cache.get(refreshTokenCacheKey)) || config.xiaoyuzhou.refresh_token;
    if (!refreshToken) {
        return;
    }

    refreshPromise ||= (async () => {
        try {
            const headers: Record<string, string> = {
                Accept: '*/*',
                'Accept-Language': 'zh-Hant-HK;q=1.0, zh-Hans-CN;q=0.9',
                'App-BuildNo': '1576',
                'App-Version': '2.57.1',
                BundleID: 'app.podcast.cosmos',
                'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
                Manufacturer: 'Apple',
                Market: 'AppStore',
                Model: 'iPhone14,2',
                OS: 'ios',
                'OS-Version': '17.4.1',
                Timezone: 'Asia/Shanghai',
                'User-Agent': 'Xiaoyuzhou/2.57.1 (build:1576; iOS 17.4.1)',
                WifiConnected: 'true',
                'app-permissions': '4',
                'x-custom-xiaoyuzhou-app-dev': '',
                'x-jike-refresh-token': refreshToken,
            };
            if (config.xiaoyuzhou.device_id) {
                headers['x-jike-device-id'] = config.xiaoyuzhou.device_id;
            }

            const response: any = await ofetch(`${apiBaseUrl}/app_auth_tokens.refresh`, {
                method: 'POST',
                headers,
            });
            const nextAccessToken = response['x-jike-access-token'];
            const nextRefreshToken = response['x-jike-refresh-token'];
            if (!nextAccessToken) {
                return;
            }
            if (nextRefreshToken) {
                await cache.set(refreshTokenCacheKey, nextRefreshToken, refreshTokenCacheExpire);
            }
            await cache.set(accessTokenCacheKey, nextAccessToken, accessTokenCacheExpire);
            refreshedAccessToken = {
                value: nextAccessToken,
                expiresAt: Date.now() + accessTokenExpire,
            };
            return nextAccessToken;
        } catch {
            return;
        }
    })();

    const currentRefreshPromise = refreshPromise;
    if (!currentRefreshPromise) {
        return;
    }

    try {
        return await currentRefreshPromise;
    } finally {
        if (refreshPromise === currentRefreshPromise) {
            refreshPromise = undefined;
        }
    }
}

async function getAuthenticatedEpisode(eid: string, accessToken?: string) {
    if (!accessToken) {
        return;
    }

    try {
        const response: any = await ofetch(`${apiBaseUrl}/v1/episode/get?eid=${eid}`, {
            headers: getAuthHeaders(accessToken),
        });
        return response.data;
    } catch {
        return;
    }
}

async function getPublicEpisode(eid: string, buildId: string) {
    const response: any = await ofetch(`${baseUrl}/_next/data/${buildId}/episode/${eid}.json`);
    return response.pageProps.episode;
}

async function getAuthenticatedPodcast(pid: string, accessToken: string) {
    try {
        const response: any = await ofetch(`${apiBaseUrl}/v1/podcast/get?pid=${pid}`, {
            headers: getAuthHeaders(accessToken),
        });
        return response.data;
    } catch {
        return;
    }
}

async function getAuthenticatedEpisodeList(pid: string, accessToken: string) {
    try {
        const response: any = await ofetch(`${apiBaseUrl}/v1/episode/list`, {
            method: 'POST',
            body: {
                order: 'desc',
                pid,
            },
            headers: {
                'Content-Type': 'application/json',
                ...getAuthHeaders(accessToken),
            },
        });
        return response.data;
    } catch {
        return;
    }
}

async function getAuthenticatedPodcastData(id: string, accessToken: string) {
    const podcast = await getAuthenticatedPodcast(id, accessToken);
    if (podcast?.pid) {
        return { podcastId: podcast.pid, podcast };
    }

    const episode = await getAuthenticatedEpisode(id, accessToken);
    if (!episode?.pid) {
        return;
    }

    const episodePodcast = await getAuthenticatedPodcast(episode.pid, accessToken);
    if (episodePodcast?.pid) {
        return { podcastId: episodePodcast.pid, podcast: episodePodcast };
    }
}

async function handler(ctx) {
    const accessToken = await getAccessToken();
    const id = ctx.req.param('id');
    let podcast;
    let episodes;
    let pageData;
    let episodeAccessToken;

    if (accessToken) {
        const authenticatedPodcastData = await getAuthenticatedPodcastData(id, accessToken);
        if (authenticatedPodcastData) {
            const authenticatedEpisodes = await getAuthenticatedEpisodeList(authenticatedPodcastData.podcastId, accessToken);
            if (Array.isArray(authenticatedEpisodes)) {
                podcast = authenticatedPodcastData.podcast;
                episodes = authenticatedEpisodes;
                episodeAccessToken = accessToken;
            }
        }
    }

    if (!episodes) {
        let link;
        let response;
        let $;

        // First try podcast URL, if that fails try episode URL
        try {
            link = `${baseUrl}/podcast/${id}`;
            response = await ofetch(link);

            $ = load(response);
            const nextDataElement = $('#__NEXT_DATA__').get(0);
            pageData = JSON.parse(nextDataElement.children[0].data);

            // If no episodes found, we should try episode URL
            if (!pageData.props.pageProps.podcast?.episodes) {
                throw new Error('No episodes found in podcast data');
            }
        } catch {
            // Try as episode instead
            link = `${baseUrl}/episode/${id}`;
            response = await ofetch(link);

            $ = load(response);
            const podcastLink = $('a[href^="/podcast/"].name').attr('href');

            if (podcastLink) {
                const podcastId = podcastLink.split('/').pop();
                link = `${baseUrl}/podcast/${podcastId}`;
                response = await ofetch(link);

                $ = load(response);
                const nextDataElement = $('#__NEXT_DATA__').get(0);
                pageData = JSON.parse(nextDataElement.children[0].data);
            }
        }

        podcast = pageData.props.pageProps.podcast;
        episodes = podcast.episodes;
    }

    episodes = await Promise.all(
        episodes.map((item) =>
            cache.tryGet(`${baseUrl}/episode/${item.eid}:${episodeAccessToken ? 'authenticated' : 'public'}`, async () => {
                const episodeItem = episodeAccessToken ? (await getAuthenticatedEpisode(item.eid, episodeAccessToken)) || item : await getPublicEpisode(item.eid, pageData.buildId);
                return {
                    title: decorateTitle(episodeItem),
                    enclosure_url: getEnclosureUrl(episodeItem),
                    itunes_duration: episodeItem.duration,
                    enclosure_type: episodeItem.media?.mimeType || 'audio/mpeg',
                    link: `${baseUrl}/episode/${episodeItem.eid}`,
                    eid: episodeItem.eid,
                    pubDate: parseDate(episodeItem.pubDate),
                    itunes_item_image: (episodeItem.image || episodeItem.podcast?.image)?.smallPicUrl,
                    description: episodeItem.shownotes || episodeItem.description || episodeItem.title || '',
                } as DataItem;
            })
        )
    );

    return {
        title: podcast.title,
        link: `${baseUrl}/podcast/${podcast.pid}`,
        itunes_author: podcast.author,
        itunes_category: '',
        image: podcast.image.smallPicUrl,
        item: episodes,
        description: podcast.description,
    };
}
