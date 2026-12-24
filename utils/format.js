/**
 * 通用格式化工具
 */

function pad(n) {
  return n < 10 ? `0${n}` : `${n}`
}

/**
 * 把 Date 对象 / 时间字符串 / 时间戳格式化为 2026-12-11 13:40
 * 云数据库 serverDate 写进去的时间，读出来是 Date 对象
 * @param {Date|string|number} value
 * @returns {string} 无法解析时返回空字符串
 */
function formatDateTime(value) {
  if (!value) return ''
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 只保留日期：2026-12-11 */
function formatDate(value) {
  const full = formatDateTime(value)
  return full ? full.split(' ')[0] : ''
}

module.exports = {
  formatDateTime,
  formatDate
}
