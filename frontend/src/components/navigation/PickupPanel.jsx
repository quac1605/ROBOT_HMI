import { useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Paper,
  Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';

const labels = ['X (m)', 'Y (m)', 'Góc quay (°)'];
const degrees = theta => Number((theta / (Math.PI / 180)).toFixed(6));
const describe = point => `P${point.id} · X ${point.x} m · Y ${point.y} m · ${degrees(point.theta)}°`;

function PickupDialog({ pickups, mapName }) {
  const { dialog: { action, point, hits }, busy, choose, cancel, confirm } = pickups;
  const deleting = action === 'delete';
  return (
    <Dialog open maxWidth="xs" fullWidth onClose={cancel} aria-labelledby="pickup-title">
      <DialogTitle id="pickup-title">
        {hits ? 'Chọn vị trí lấy hàng' : deleting ? 'Xóa vị trí lấy hàng?' : 'Đi đến vị trí này?'}
      </DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>
        <Typography color="text.secondary" gutterBottom>Bản đồ {mapName}</Typography>
        {hits ? <Stack spacing={1}>
          {hits.map(item => <Button key={item.id} variant="outlined" onClick={() => choose(item)}
            sx={{ textTransform: 'none', justifyContent: 'start' }}>{describe(item)}</Button>)}
        </Stack> : <Typography fontWeight={600}>{describe(point)}</Typography>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus disabled={Boolean(busy)} onClick={cancel}>Hủy</Button>
        {!hits && <Button color={deleting ? 'error' : 'primary'} variant="contained" disabled={Boolean(busy)}
          onClick={confirm}>{busy ? (deleting ? 'Đang xóa…' : 'Đang gửi…') : deleting ? 'Xóa' : 'Đồng ý'}</Button>}
      </DialogActions>
    </Dialog>
  );
}

export default function PickupPanel({ pickups, mapName }) {
  const [values, setValues] = useState(['', '', '']);
  const { ready, positions, busy, feedback, dialog, save, reload, remove } = pickups;
  const disabled = !pickups.loaded || Boolean(busy);

  return (
    <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 2, minWidth: 0 }}>
      <Stack spacing={1.5}>
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography variant="subtitle2" fontWeight={700}>Vị trí lấy hàng</Typography>
          <Button size="small" disabled={!ready || Boolean(busy)} onClick={reload}>Tải lại</Button>
        </Stack>
        <Box component="form" onSubmit={event => { event.preventDefault(); if (!disabled) void save(values); }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(95px, 1fr))', gap: 1 }}>
            {labels.map((label, i) => <TextField key={label} label={label} size="small" disabled={disabled}
              value={values[i]} autoComplete="off" slotProps={{ inputLabel: { shrink: true } }}
              onChange={event => setValues(values.map((v, j) => i === j ? event.target.value : v))} />)}
          </Box>
          <Button type="submit" fullWidth size="small" sx={{ mt: 1 }} variant="contained" disabled={disabled}>
            {busy === 'save' ? 'Đang lưu…' : 'Lưu vị trí'}
          </Button>
        </Box>
        {feedback && !feedback.dispatch && <Alert severity={feedback.severity}>{feedback.message}</Alert>}
        {!ready || busy === 'load' || !positions.length
          ? <Typography role="status" variant="body2" color="text.secondary">
            {!ready ? 'Chọn bản đồ và chờ /map khớp để quản lý vị trí.'
              : busy === 'load' ? 'Đang tải vị trí…' : !feedback ? 'Bản đồ này chưa có vị trí lấy hàng.' : ''}
          </Typography>
          : <>
            <Typography variant="caption">Chạm vào khung màu cam trên bản đồ để chọn đích.</Typography>
            <TableContainer sx={{ maxHeight: 256 }}>
              <Table stickyHeader size="small" aria-label="Danh sách vị trí lấy hàng"
                sx={{ '& .MuiTableCell-root': { px: 0.75, py: 0.5, whiteSpace: 'nowrap', fontSize: '0.8rem' } }}>
                <TableHead><TableRow>
                  <TableCell>Mã</TableCell>
                  {labels.map(label => <TableCell key={label} align="right">{label}</TableCell>)}
                  <TableCell aria-label="Thao tác" />
                </TableRow></TableHead>
                <TableBody>
                  {positions.map(point => <TableRow key={point.id}>
                    <TableCell component="th" scope="row" sx={{ fontWeight: 700, color: '#852600' }}>P{point.id}</TableCell>
                    <TableCell align="right">{point.x}</TableCell>
                    <TableCell align="right">{point.y}</TableCell>
                    <TableCell align="right">{degrees(point.theta)}</TableCell>
                    <TableCell align="right">
                      <Button color="error" size="small" disabled={disabled} sx={{ minWidth: 0 }}
                        aria-label={`Xóa P${point.id}`} onClick={() => remove(point)}>Xóa</Button>
                    </TableCell>
                  </TableRow>)}
                </TableBody>
              </Table>
            </TableContainer>
          </>}
      </Stack>
      {dialog && <PickupDialog key={dialog.action} pickups={pickups} mapName={mapName} />}
    </Paper>
  );
}
