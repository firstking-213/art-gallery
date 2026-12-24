/**
 * 云开发数据访问层
 * 把所有 wx.cloud / 数据库操作集中在这里，页面只关心业务本身。
 *
 * 权限模型（免费版也能安全分享）：
 *   集合 arts 与云存储均为「仅创建者可读写」，数据对外完全封闭。
 *   好友浏览分享画册时，由云函数 getAlbum 以管理员权限取作品并转成
 *   https 临时链接返回，绕开免费版云存储不支持公有读的限制。
 *   因此"我的作品"查询仍显式带上 where({ _openid: '{openid}' })，
 *   即使以后权限调整也不会混入他人作品。
 */
const { COLLECTION, PAGE_SIZE } = require('../config')

/**
 * 云开发占位符：小程序端执行查询时会被自动替换成当前用户 openid。
 * 注意只能作为「查询条件里的值」使用，不能自己拿去比较或存库。
 */
const MY_OPENID = '{openid}'

/** 取数据库实例（惰性取值，确保 wx.cloud.init 已执行） */
function getDB() {
  return wx.cloud.database()
}

/**
 * 指定查询范围：传作者 openid 查某人（访客浏览分享画册），
 * 不传则查自己（首页"我的画作"）。
 */
function buildQuery(authorOpenid) {
  return getDB()
    .collection(COLLECTION)
    .where({ _openid: authorOpenid || MY_OPENID })
}

/**
 * 分页拉取画作，按创建时间倒序
 * @param {number} page 页码，从 0 开始
 * @param {string} [authorOpenid] 作者 openid；留空表示只查自己
 * @returns {Promise<Array>}
 */
async function fetchArts(page = 0, authorOpenid = '') {
  const res = await buildQuery(authorOpenid)
    .orderBy('createdAt', 'desc')
    .skip(page * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .get()
  return res.data || []
}

/**
 * 统计画作总数（首页显示"共 N 幅"）
 * @param {string} [authorOpenid] 作者 openid；留空表示只统计自己
 * @returns {Promise<number>}
 */
async function countArts(authorOpenid = '') {
  const res = await buildQuery(authorOpenid).count()
  return res.total || 0
}

/**
 * 通过云函数获取分享画册（好友访客模式）
 * 云函数以管理员权限查作者的全部作品并转成 https 临时链接，
 * 返回 { list, total, hasMore, coverUrl }。
 * @param {string} fromArtId 分享卡片里的锚点作品 id
 * @param {number} page 页码，从 0 开始
 */
async function fetchSharedAlbum(fromArtId, page = 0) {
  const res = await wx.cloud.callFunction({
    name: 'getAlbum',
    data: { action: 'album', from: fromArtId, page, pageSize: PAGE_SIZE }
  })
  const result = res.result || {}
  if (result.error) throw new Error(result.error)
  return result
}

/**
 * 通过云函数获取单幅作品（详情页访客模式）
 * @param {string} id 作品 _id
 * @returns {Promise<Object>} 带 tempUrl 的作品对象
 */
async function getSharedArt(id) {
  const res = await wx.cloud.callFunction({
    name: 'getAlbum',
    data: { action: 'art', id }
  })
  const result = res.result || {}
  if (result.error || !result.art) {
    throw new Error(result.error || '作品不存在或已删除')
  }
  return result.art
}

/**
 * 把云存储 fileID 换成 https 临时链接（仅本人模式使用）
 * 用途：分享卡片（onShareAppMessage）的 imageUrl 不接受 cloud:// 开头的 fileID，
 * 必须是本地路径或网络图片地址，否则封面是空白。
 * 访客模式的临时链接由云函数 getAlbum 直接返回。
 * @param {string} fileID
 * @returns {Promise<string>} 转换失败返回空字符串，调用方降级处理
 */
async function getTempUrl(fileID) {
  if (!fileID) return ''
  if (/^https?:\/\//.test(fileID)) return fileID

  try {
    const res = await wx.cloud.getTempFileURL({ fileList: [fileID] })
    const item = res.fileList && res.fileList[0]
    return (item && item.tempFileURL) || ''
  } catch (err) {
    console.warn('[cloud] 获取临时链接失败', err)
    return ''
  }
}

/**
 * 上传图片到云存储
 * 路径形如 arts/1754891234567_a1b2c3.jpg
 * （客户端拿不到 openid，所以用时间戳 + 随机串保证唯一）
 * @param {string} localPath 本地临时文件路径
 * @returns {Promise<string>} fileID，可直接给 <image src> 用
 */
async function uploadImage(localPath) {
  const matched = String(localPath).match(/\.([a-zA-Z0-9]+)$/)
  const ext = matched ? matched[1] : 'jpg'
  const cloudPath = `arts/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`

  const res = await wx.cloud.uploadFile({ cloudPath, filePath: localPath })
  return res.fileID
}

/**
 * 写入一条画作记录
 * createdAt 用 serverDate()，避免手机本地时间不准导致排序错乱
 * @param {{title:string, fileID:string, width?:number, height?:number}} payload
 * @returns {Promise<string>} 新记录的 _id
 */
async function addArt({ title, fileID, width, height }) {
  const db = getDB()
  const data = {
    title,
    fileID,
    createdAt: db.serverDate()
  }
  // 宽高用于详情页占位，缺省不写脏字段
  if (width) data.width = width
  if (height) data.height = height

  const res = await db.collection(COLLECTION).add({ data })
  return res._id
}

/**
 * 按 _id 读取单条画作
 * @param {string} id
 * @returns {Promise<Object>}
 */
async function getArt(id) {
  const res = await getDB()
    .collection(COLLECTION)
    .doc(id)
    .get()
  return res.data
}

/**
 * 修改作品名称
 * 只更新 title 与 updatedAt 两个字段，图片和创建时间不动。
 * （集合权限为「仅创建者可读写」，本人才能 update 自己的记录）
 * @param {string} id 记录 _id
 * @param {string} title 新名称，调用方需先 trim 并校验非空
 */
async function updateArtTitle(id, title) {
  const db = getDB()
  await db
    .collection(COLLECTION)
    .doc(id)
    .update({
      data: {
        title,
        updatedAt: db.serverDate()
      }
    })
}

/**
 * 删除画作：先删数据库记录，再删云存储文件
 * 文件删除失败只打日志，不阻断流程——记录已删除，
 * 用户视角已经删掉了，残留文件可以在控制台批量清理。
 * @param {string} id
 * @param {string} fileID
 */
async function removeArt(id, fileID) {
  await getDB().collection(COLLECTION).doc(id).remove()

  if (fileID) {
    try {
      await wx.cloud.deleteFile({ fileList: [fileID] })
    } catch (err) {
      console.warn('[cloud] 云存储文件删除失败，可在控制台手动清理：', fileID, err)
    }
  }
}

module.exports = {
  MY_OPENID,
  fetchArts,
  countArts,
  fetchSharedAlbum,
  getSharedArt,
  getTempUrl,
  uploadImage,
  addArt,
  getArt,
  updateArtTitle,
  removeArt
}
