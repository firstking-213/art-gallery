/**
 * 云函数 getAlbum：分享画册的数据代理
 *
 * 为什么需要它：
 *   免费版云存储不支持「所有用户可读」，好友客户端直接拿 cloud:// fileID
 *   会看到裂图。云函数以管理员权限运行，不受客户端存储权限限制，
 *   可以读取任意作品并调用 getTempFileURL 换成带签名的 https 临时链接
 *   （有效期约 2 小时，每次进入页面都会重新取）。
 *
 * 附带好处：
 *   数据库与云存储权限都可以收回「仅创建者可读写」，数据对外完全封闭，
 *   好友只能通过分享链接里的作品 id 间接读取该作者的作品。
 *
 * 入参 action：
 *   'album' —— 浏览某作者的全部作品（首页访客模式）
 *              { action: 'album', from: '<锚点作品id>', page: 0, pageSize: 10 }
 *   'art'   —— 读取单幅作品（详情页访客模式）
 *              { action: 'art', id: '<作品id>' }
 */
const cloud = require('wx-server-sdk')

// DYNAMIC_CURRENT_ENV 自动指向当前云环境，无需硬编码环境 ID
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const COLLECTION = 'arts'

/**
 * 把一组 fileID 批量换成 https 临时链接
 * 返回 { [fileID]: tempFileURL }，单次最多 50 个（分页 10 条远低于上限）
 */
async function resolveTempUrls(fileList) {
  const unique = Array.from(new Set(fileList.filter(Boolean)))
  if (!unique.length) return {}

  try {
    const res = await cloud.getTempFileURL({ fileList: unique })
    const map = {}
    ;(res.fileList || []).forEach((item) => {
      if (item && item.fileID && item.tempFileURL) {
        map[item.fileID] = item.tempFileURL
      }
    })
    return map
  } catch (err) {
    console.error('[getAlbum] getTempFileURL 失败', err)
    return {}
  }
}

/** 给作品记录附上 tempUrl，供小程序端 <image src> 直接使用 */
function decorate(record, urlMap) {
  return {
    _id: record._id,
    title: record.title || '',
    fileID: record.fileID || '',
    tempUrl: urlMap[record.fileID] || '',
    width: record.width,
    height: record.height,
    createdAt: record.createdAt
  }
}

/**
 * 浏览某作者的全部作品
 * @param {string} from 分享卡片里的锚点作品 id，用于定位作者
 * @param {number} page 页码，从 0 开始
 * @param {number} pageSize 每页条数
 */
async function getAlbum(from, page, pageSize) {
  if (!from) throw new Error('缺少 from 参数')

  // 第一步：读锚点作品，拿到作者 openid
  const anchor = await db.collection(COLLECTION).doc(from).get()
  const author = anchor.data && anchor.data._openid
  if (!author) throw new Error('锚点作品不存在或缺少作者信息')

  const safePage = Math.max(0, Number(page) || 0)
  const safeSize = Math.min(20, Math.max(1, Number(pageSize) || 10))

  // 第二步：按作者分页查全部画作，与客户端保持同样的倒序
  const [listRes, countRes] = await Promise.all([
    db.collection(COLLECTION)
      .where({ _openid: author })
      .orderBy('createdAt', 'desc')
      .skip(safePage * safeSize)
      .limit(safeSize)
      .get(),
    db.collection(COLLECTION).where({ _openid: author }).count()
  ])

  const records = listRes.data || []
  const total = countRes.total || 0
  const urlMap = await resolveTempUrls(records.map((r) => r.fileID))
  const list = records.map((r) => decorate(r, urlMap))

  return {
    list,
    total,
    hasMore: (safePage + 1) * safeSize < total,
    // 分享封面用第一幅的临时链接，避免访客转发时出现空白封面
    coverUrl: list.length ? list[0].tempUrl : ''
  }
}

/** 读取单幅作品，带临时链接 */
async function getArt(id) {
  if (!id) throw new Error('缺少 id 参数')

  const res = await db.collection(COLLECTION).doc(id).get()
  const record = res.data
  if (!record) throw new Error('作品不存在')

  const urlMap = await resolveTempUrls([record.fileID])
  return { art: decorate(record, urlMap) }
}

exports.main = async (event = {}) => {
  try {
    if (event.action === 'art') {
      return await getArt(event.id)
    }
    return await getAlbum(event.from, event.page, event.pageSize)
  } catch (err) {
    console.error('[getAlbum] 执行失败', err)
    return {
      error: err.message || '读取画册失败',
      list: [],
      total: 0,
      hasMore: false,
      coverUrl: ''
    }
  }
}
