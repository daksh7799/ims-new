import { useEffect, useState, useCallback, useRef } from 'react'
import { supabase } from '../supabaseClient'
import { useToast } from '../ui/toast'
import { downloadCSV } from '../utils/csv'

const PAGE_SIZE_OPTIONS = [25, 50, 100]

export default function NLCMatrix() {
    const { push } = useToast()
    const [loading, setLoading] = useState(true)
    const searchTimerRef = useRef(null)

    // Settings state
    const [settings, setSettings] = useState({
        single_packet_cost: 15,
        extra_packet_cost: 10,
        jar_cost: 20,
        katta_cost: 50,
        slayzo_jar_cost: 25,
        bp_cost: 0,
        sp_cost: 0
    })
    const [savingSettings, setSavingSettings] = useState(false)
    const [exporting, setExporting] = useState(false)

    // Pagination state
    const [page, setPage] = useState(0)
    const [pageSize, setPageSize] = useState(50)
    const [total, setTotal] = useState(0)
    const pageCount = Math.max(1, Math.ceil(total / pageSize))

    // Search state — debounced
    const [searchQuery, setSearchQuery] = useState('')
    const [activeSearch, setActiveSearch] = useState('')

    // Data state
    const [matrixData, setMatrixData] = useState([])

    // Load settings once on mount
    useEffect(() => {
        async function fetchSettings() {
            const { data } = await supabase
                .from('nlc_settings')
                .select('*')
                .eq('id', 1)
                .maybeSingle()
            if (data) setSettings({
                single_packet_cost: data.single_packet_cost ?? 15,
                extra_packet_cost: data.extra_packet_cost ?? 10,
                jar_cost: data.jar_cost ?? 20,
                katta_cost: data.katta_cost ?? 50,
                slayzo_jar_cost: data.slayzo_jar_cost ?? 25,
                bp_cost: data.bp_cost ?? 0,
                sp_cost: data.sp_cost ?? 0
            })
        }
        fetchSettings()
    }, [])

    // Server-side data fetch (page + search)
    const fetchData = useCallback(async (p, ps, q) => {
        setLoading(true)
        try {
            const from = p * ps
            const to = from + ps - 1

            let query = supabase
                .from('v_nlc_matrix_aggregated')
                .select('*', { count: 'estimated' })
                .order('sku', { ascending: true })
                .range(from, to)

            if (q) {
                query = query.or(`sku.ilike.%${q}%,sku_description.ilike.%${q}%`)
            }

            const { data, error, count } = await query
            if (error) throw error

            setMatrixData(data || [])
            setTotal(count ?? 0)
        } catch (err) {
            push(`Load error: ${err.message}`, 'err')
        } finally {
            setLoading(false)
        }
    }, [push])

    // Refetch when page, pageSize, or activeSearch changes
    useEffect(() => {
        fetchData(page, pageSize, activeSearch)
    }, [page, pageSize, activeSearch, fetchData])

    // Debounce search input — fires after 400ms idle
    function handleSearchChange(val) {
        setSearchQuery(val)
        clearTimeout(searchTimerRef.current)
        searchTimerRef.current = setTimeout(() => {
            setPage(0)
            setActiveSearch(val)
        }, 400)
    }

    // Packaging cost calc (runs client-side on fetched page only)
    function calcPkgCost(packagingType, qty) {
        const type = String(packagingType || '').toLowerCase()
        const jarCost = Number(settings.jar_cost) || 0
        const slayzoJarCost = Number(settings.slayzo_jar_cost) || 0
        const bpCost = Number(settings.bp_cost) || 0
        const spCost = Number(settings.sp_cost) || 0
        const singleCost = Number(settings.single_packet_cost) || 0
        const extraCost = Number(settings.extra_packet_cost) || 0

        if (type === 'slayzo_jar') return slayzoJarCost * qty
        if (type === 'jar') return jarCost * qty
        if (type === 'bp') return bpCost * qty
        if (type === 'sp') return spCost * qty
        if (qty <= 0) return 0
        if (qty === 1) return singleCost
        return qty * extraCost
    }

    async function saveSettings() {
        setSavingSettings(true)
        try {
            const payload = {
                p_single: Number(settings.single_packet_cost) || 0,
                p_extra: Number(settings.extra_packet_cost) || 0,
                p_jar: Number(settings.jar_cost) || 0,
                p_katta: Number(settings.katta_cost) || 0,
                p_slayzo_jar: Number(settings.slayzo_jar_cost) || 0,
                p_bp: Number(settings.bp_cost) || 0,
                p_sp: Number(settings.sp_cost) || 0
            }

            const { error } = await supabase.rpc('update_nlc_settings', payload)
            if (error) {
                // Fallback if your SQL RPC function hasn't been updated with p_bp / p_sp yet
                const { error: fallbackErr } = await supabase
                    .from('nlc_settings')
                    .update({
                        single_packet_cost: payload.p_single,
                        extra_packet_cost: payload.p_extra,
                        jar_cost: payload.p_jar,
                        katta_cost: payload.p_katta,
                        slayzo_jar_cost: payload.p_slayzo_jar,
                        bp_cost: payload.p_bp,
                        sp_cost: payload.p_sp
                    })
                    .eq('id', 1)
                if (fallbackErr) throw error
            }
            push('Settings saved!', 'ok')
        } catch (err) {
            push(`Settings error: ${err.message}`, 'err')
        } finally {
            setSavingSettings(false)
        }
    }

    function computeRowCosts(row, costs) {
        const { jarCost, slayzoJarCost, bpCost, spCost, singleCost, extraCost, kattaCost } = costs
        const items = Array.isArray(row.items) ? row.items : []
        const isKatta = /10kg|20kg/i.test(row.sku)

        const normalizePkg = (t) => String(t || '').toLowerCase()
        const isFixedPack = (t) => ['jar', 'slayzo_jar', 'bp', 'sp'].includes(normalizePkg(t))

        const totalNormalQty = items.reduce((s, it) => s + (!isFixedPack(it.packaging_type) ? (Number(it.qty_per_sku) || 0) : 0), 0)
        const totalJarQty = items.reduce((s, it) => s + (normalizePkg(it.packaging_type) === 'jar' ? (Number(it.qty_per_sku) || 0) : 0), 0)
        const totalSlayzoQty = items.reduce((s, it) => s + (normalizePkg(it.packaging_type) === 'slayzo_jar' ? (Number(it.qty_per_sku) || 0) : 0), 0)
        const totalBpQty = items.reduce((s, it) => s + (normalizePkg(it.packaging_type) === 'bp' ? (Number(it.qty_per_sku) || 0) : 0), 0)
        const totalSpQty = items.reduce((s, it) => s + (normalizePkg(it.packaging_type) === 'sp' ? (Number(it.qty_per_sku) || 0) : 0), 0)

        let totalPkgCost =
            totalJarQty * jarCost +
            totalSlayzoQty * slayzoJarCost +
            totalBpQty * bpCost +
            totalSpQty * spCost

        if (isKatta) totalPkgCost += kattaCost
        else if (totalNormalQty === 1) totalPkgCost += singleCost
        else if (totalNormalQty > 1) totalPkgCost += totalNormalQty * extraCost

        let totalBomCost = 0
        const enrichedItems = items.map(it => {
            const type = normalizePkg(it.packaging_type)
            const qty = Number(it.qty_per_sku) || 0
            let pkgCost = 0

            if (type === 'slayzo_jar') pkgCost = slayzoJarCost * qty
            else if (type === 'jar') pkgCost = jarCost * qty
            else if (type === 'bp') pkgCost = bpCost * qty
            else if (type === 'sp') pkgCost = spCost * qty
            else if (isKatta) pkgCost = totalNormalQty > 0 ? (kattaCost / totalNormalQty) * qty : 0
            else if (totalNormalQty === 1) pkgCost = singleCost
            else pkgCost = qty * extraCost

            const bomLine = (Number(it.bom_cost) || 0) * qty
            totalBomCost += bomLine
            return { ...it, pkgCost, bomLine }
        })

        const totalWeight = enrichedItems.reduce((s, it) => s + (Number(it.total_weight) || 0) * (Number(it.qty_per_sku) || 0), 0)
        const nlc = totalBomCost + totalPkgCost
        const derivedFinalCostPerKg = totalWeight > 0 ? (totalBomCost / totalWeight) : 0

        return { enrichedItems, totalBomCost, totalPkgCost, totalWeight, nlc, derivedFinalCostPerKg }
    }

    async function exportCSV() {
        setExporting(true)
        try {
            let allData = []
            let pageIndex = 0
            const CHUNK_SIZE = 1000

            while (true) {
                const from = pageIndex * CHUNK_SIZE
                const to = from + CHUNK_SIZE - 1

                let query = supabase
                    .from('v_nlc_matrix_aggregated')
                    .select('*')
                    .order('sku', { ascending: true })
                    .range(from, to)

                if (activeSearch) {
                    query = query.or(`sku.ilike.%${activeSearch}%,sku_description.ilike.%${activeSearch}%`)
                }

                const { data, error } = await query
                if (error) throw error

                if (!data || data.length === 0) break
                allData.push(...data)
                if (data.length < CHUNK_SIZE) break
                pageIndex++
            }

            if (allData.length === 0) {
                push('No data to export', 'warn')
                return
            }

            const costs = {
                jarCost: Number(settings.jar_cost) || 0,
                slayzoJarCost: Number(settings.slayzo_jar_cost) || 0,
                bpCost: Number(settings.bp_cost) || 0,
                spCost: Number(settings.sp_cost) || 0,
                singleCost: Number(settings.single_packet_cost) || 0,
                extraCost: Number(settings.extra_packet_cost) || 0,
                kattaCost: Number(settings.katta_cost) || 0
            }

            const csvRows = allData.map(row => {
                const { enrichedItems, totalBomCost, totalPkgCost, totalWeight, nlc, derivedFinalCostPerKg } = computeRowCosts(row, costs)
                const fgsFormatted = enrichedItems.map(it => `${it.qty_per_sku}x ${it.finished_good_name}`).join('; ')
                const pkgTypesFormatted = enrichedItems.map(it => String(it.packaging_type || '').toUpperCase()).join('; ')

                return {
                    'SKU': row.sku || '',
                    'Description': row.sku_description || '',
                    'Finished Goods': fgsFormatted,
                    'Total Weight (kg)': totalWeight.toFixed(3),
                    'Final Cost/kg (auto)': derivedFinalCostPerKg.toFixed(2),
                    'BOM Cost (₹)': totalBomCost.toFixed(2),
                    'Est. Total Cost (₹)': totalBomCost.toFixed(2),
                    'Packaging Type': pkgTypesFormatted,
                    'Packaging Cost (₹)': totalPkgCost.toFixed(2),
                    'NLC (₹)': nlc.toFixed(2)
                }
            })

            downloadCSV(`nlc_matrix_export.csv`, csvRows)
            push('Export completed!', 'ok')
        } catch (err) {
            push(`Export error: ${err.message}`, 'err')
        } finally {
            setExporting(false)
        }
    }

    const activeCosts = {
        jarCost: Number(settings.jar_cost) || 0,
        slayzoJarCost: Number(settings.slayzo_jar_cost) || 0,
        bpCost: Number(settings.bp_cost) || 0,
        spCost: Number(settings.sp_cost) || 0,
        singleCost: Number(settings.single_packet_cost) || 0,
        extraCost: Number(settings.extra_packet_cost) || 0,
        kattaCost: Number(settings.katta_cost) || 0
    }

    return (
        <div className="grid">
            <div className="card">
                <div className="hd">
                    <b>NLC Matrix</b>
                    <div className="row" style={{ gap: 8 }}>
                        <span className="badge">{total} SKUs</span>
                        <button className="btn outline small" onClick={exportCSV} disabled={loading || exporting || !total}>
                            {exporting ? 'Exporting...' : 'Export CSV'}
                        </button>
                        <button className="btn ghost small" onClick={() => fetchData(page, pageSize, activeSearch)} disabled={loading}>
                            Refresh
                        </button>
                    </div>
                </div>

                {/* Settings panel */}
                <div style={{ padding: '12px 16px', background: 'var(--bg-alt)', borderBottom: '1px solid var(--border)' }}>
                    <div className="row" style={{ gap: 20, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                        <b style={{ marginRight: 4 }}>Packaging Costs (₹):</b>
                        <div>
                            <label>Single Packet</label>
                            <input type="number" value={settings.single_packet_cost}
                                onChange={e => setSettings({ ...settings, single_packet_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>Extra Packet</label>
                            <input type="number" value={settings.extra_packet_cost}
                                onChange={e => setSettings({ ...settings, extra_packet_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>Jar</label>
                            <input type="number" value={settings.jar_cost}
                                onChange={e => setSettings({ ...settings, jar_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>Slayzo Jar</label>
                            <input type="number" value={settings.slayzo_jar_cost}
                                onChange={e => setSettings({ ...settings, slayzo_jar_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>BP (Big Pack)</label>
                            <input type="number" value={settings.bp_cost}
                                onChange={e => setSettings({ ...settings, bp_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>SP (Small Pack)</label>
                            <input type="number" value={settings.sp_cost}
                                onChange={e => setSettings({ ...settings, sp_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <div>
                            <label>Katta</label>
                            <input type="number" value={settings.katta_cost}
                                onChange={e => setSettings({ ...settings, katta_cost: e.target.value })}
                                style={{ width: 90, marginLeft: 6 }} />
                        </div>
                        <button className="btn small" onClick={saveSettings} disabled={savingSettings}>
                            {savingSettings ? 'Saving…' : 'Save Settings'}
                        </button>
                    </div>
                </div>

                <div className="bd">
                    {/* Search + Pagination top bar */}
                    <div className="row" style={{ marginBottom: 12, gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                        <input
                            placeholder="Search SKU or description…"
                            value={searchQuery}
                            onChange={e => handleSearchChange(e.target.value)}
                            style={{ width: 280 }}
                        />
                        <select value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(0) }}>
                            {PAGE_SIZE_OPTIONS.map(n => <option key={n} value={n}>{n} / page</option>)}
                        </select>
                        <span className="badge">Page {page + 1} / {pageCount}</span>
                        <button className="btn small outline" onClick={() => setPage(p => p - 1)} disabled={page === 0 || loading}>Prev</button>
                        <button className="btn small outline" onClick={() => setPage(p => p + 1)} disabled={page + 1 >= pageCount || loading}>Next</button>
                    </div>

                    <div style={{ overflowX: 'auto' }}>
                        <table className="table">
                            <thead>
                                <tr>
                                    <th>SKU</th>
                                    <th>Finished Goods</th>
                                    <th style={{ textAlign: 'right' }}>Total Wt (kg)</th>
                                    <th style={{ textAlign: 'right' }}>Final Cost/kg (auto)</th>
                                    <th style={{ textAlign: 'right' }}>BOM Cost (₹)</th>
                                    <th style={{ textAlign: 'right' }}>Est. Total Cost</th>
                                    <th>Pkg Type</th>
                                    <th style={{ textAlign: 'right' }}>Pkg Cost</th>
                                    <th style={{ textAlign: 'right', background: 'var(--bg-alt)' }}>NLC</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading && (
                                    <tr>
                                        <td colSpan="9" className="s" style={{ textAlign: 'center', padding: 20 }}>
                                            Loading...
                                        </td>
                                    </tr>
                                )}
                                {!loading && matrixData.map(row => {
                                    const items = Array.isArray(row.items) ? row.items : []
                                    const isCombo = items.length > 1
                                    const { enrichedItems, totalBomCost, totalPkgCost, totalWeight, nlc, derivedFinalCostPerKg } = computeRowCosts(row, activeCosts)

                                    return (
                                        <tr key={row.sku}>
                                            <td>
                                                <b>{row.sku}</b>
                                                {row.sku_description && (
                                                    <div><small style={{ color: 'var(--muted)' }}>{row.sku_description}</small></div>
                                                )}
                                            </td>

                                            <td>
                                                {enrichedItems.map(it => (
                                                    <div key={it.finished_good_id} style={{ fontSize: '0.88em', padding: '1px 0' }}>
                                                        {it.qty_per_sku}x {it.finished_good_name}
                                                    </div>
                                                ))}
                                            </td>

                                            {/* Total Weight per item */}
                                            <td style={{ textAlign: 'right' }}>
                                                {enrichedItems.map(it => (
                                                    <div key={it.finished_good_id} style={{ fontSize: '0.88em', padding: '1px 0' }}>
                                                        {(Number(it.total_weight) * it.qty_per_sku).toFixed(3)}
                                                    </div>
                                                ))}
                                                {isCombo && <div style={{ borderTop: '1px solid var(--border)', fontWeight: 600 }}>{totalWeight.toFixed(3)}</div>}
                                            </td>

                                            {/* Final Cost/kg (derived from RM Master) */}
                                            <td style={{ textAlign: 'right', fontWeight: 700 }}>
                                                ₹{derivedFinalCostPerKg.toFixed(2)}
                                            </td>

                                            {/* BOM Cost (per item) */}
                                            <td style={{ textAlign: 'right', fontSize: '0.9em', color: 'var(--muted)' }}>
                                                {isCombo ? (
                                                    <>
                                                        {enrichedItems.map(it => (
                                                            <div key={it.finished_good_id} style={{ fontSize: '0.88em', padding: '1px 0' }}>
                                                                ₹{it.bomLine.toFixed(2)}
                                                            </div>
                                                        ))}
                                                        <div style={{ borderTop: '1px solid var(--border)', fontWeight: 600 }}>₹{totalBomCost.toFixed(2)}</div>
                                                    </>
                                                ) : `₹${totalBomCost.toFixed(2)}`}
                                            </td>

                                            {/* Est. Total Cost = BOM Total Cost */}
                                            <td style={{ textAlign: 'right', fontWeight: 600 }}>
                                                {totalBomCost > 0 ? `₹${totalBomCost.toFixed(2)}` : <span style={{ color: 'var(--muted)' }}>—</span>}
                                            </td>

                                            {/* Packaging type badge */}
                                            <td>
                                                {enrichedItems.map(it => {
                                                    const t = String(it.packaging_type || '').toLowerCase()
                                                    const badgeClass =
                                                        t === 'slayzo_jar' ? 'purple' :
                                                        t === 'jar' ? 'orange' :
                                                        t === 'bp' ? 'teal' :
                                                        t === 'sp' ? 'cyan' :
                                                        t === 'katta' ? 'green' : 'blue'
                                                    return (
                                                        <div key={it.finished_good_id} style={{ fontSize: '0.88em', padding: '1px 0' }}>
                                                            <span className={`badge ${badgeClass}`}>
                                                                {t.toUpperCase()}
                                                            </span>
                                                        </div>
                                                    )
                                                })}
                                            </td>

                                            {/* Packaging Cost */}
                                            <td style={{ textAlign: 'right' }}>
                                                {isCombo ? (
                                                    <>
                                                        {enrichedItems.map(it => (
                                                            <div key={it.finished_good_id} style={{ fontSize: '0.88em', color: 'var(--muted)', padding: '1px 0' }}>
                                                                ₹{it.pkgCost.toFixed(2)}
                                                            </div>
                                                        ))}
                                                        <div style={{ borderTop: '1px solid var(--border)', fontWeight: 600 }}>₹{totalPkgCost.toFixed(2)}</div>
                                                    </>
                                                ) : `₹${totalPkgCost.toFixed(2)}`}
                                            </td>

                                            {/* NLC = Est. Total Cost + Pkg Cost */}
                                            <td style={{ textAlign: 'right', fontWeight: 700, color: 'var(--primary)', background: 'var(--bg-alt)' }}>
                                                {totalBomCost > 0 ? `₹${nlc.toFixed(2)}` : <span style={{ color: 'var(--muted)' }}>—</span>}
                                            </td>
                                        </tr>
                                    )
                                })}
                                {!loading && matrixData.length === 0 && (
                                    <tr>
                                        <td colSpan="9" className="s" style={{ textAlign: 'center', padding: 20 }}>
                                            {activeSearch ? `No SKUs found for "${activeSearch}"` : 'No SKU Mappings found.'}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Bottom pagination */}
                    {pageCount > 1 && (
                        <div className="row" style={{ marginTop: 12, gap: 8, justifyContent: 'flex-end' }}>
                            <button className="btn small outline" onClick={() => setPage(0)} disabled={page === 0 || loading}>First</button>
                            <button className="btn small outline" onClick={() => setPage(p => p - 1)} disabled={page === 0 || loading}>Prev</button>
                            <span className="badge">Page {page + 1} / {pageCount} ({total} total)</span>
                            <button className="btn small outline" onClick={() => setPage(p => p + 1)} disabled={page + 1 >= pageCount || loading}>Next</button>
                            <button className="btn small outline" onClick={() => setPage(pageCount - 1)} disabled={page + 1 >= pageCount || loading}>Last</button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
