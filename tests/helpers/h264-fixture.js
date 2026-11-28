// A tiny H.264 encoder for tests: pictures of plain bands, as a stream a real
// decoder takes (WebCodecs in the browser specs). It writes what the standard calls
// the simplest stream there is: Baseline, one slice per picture, a key frame whose
// macroblocks carry their samples as they are (I_PCM, no prediction and no
// transform) and delta frames that skip every macroblock (the picture stays).
// Nothing here is a codec library; the bit layout is ITU-T H.264 section 7.3.

class Bits {
  constructor() {
    this.bytes = [];
    this.current = 0;
    this.count = 0;
  }
  u(length, value) {
    for (let bit = length - 1; bit >= 0; bit--) {
      this.current = (this.current << 1) | ((value >>> bit) & 1);
      if (++this.count === 8) {
        this.bytes.push(this.current);
        this.current = this.count = 0;
      }
    }
    return this;
  }
  // Exp-Golomb, unsigned and signed.
  ue(value) {
    const coded = value + 1;
    const length = 32 - Math.clz32(coded);
    return this.u(length - 1, 0).u(length, coded);
  }
  se(value) {
    return this.ue(value > 0 ? 2 * value - 1 : -2 * value);
  }
  align() {
    while (this.count) this.u(1, 0);
    return this;
  }
  raw(bytes) {
    for (const byte of bytes) this.bytes.push(byte);
    return this;
  }
  /** The stop bit and the zeros that end a NAL unit's payload. */
  trailing() {
    return this.u(1, 1).align();
  }
}

// A NAL unit as Annex B: the start code, the header and the payload with an 03
// after every two zeros that a 00 to 03 would follow (emulation prevention).
function nal(header, payload) {
  const out = [0, 0, 0, 1, header];
  let zeros = 0;
  for (const byte of payload) {
    if (zeros >= 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

/**
 * A stream of `width` by `height` pixels (multiples of 16):
 *
 * - `config`: the parameter sets (SPS and PPS), as a device's config packet
 * - `key(shades)`: a key frame; `shades` are the grey values (16 to 235) of its
 *   bands from top to bottom, one by default
 * - `delta()`: a frame that changes nothing
 *
 * Frames must be decoded in the order they were made.
 */
export function h264Stream(width = 720, height = 1600) {
  const [columns, rows] = [width / 16, height / 16];
  if (!Number.isInteger(columns) || !Number.isInteger(rows))
    throw RangeError("The size must be a multiple of 16.");
  const sps = new Bits()
    // Baseline with the constraint flags of a stream every decoder takes, level 4.2.
    .u(8, 66)
    .u(8, 0xc0)
    .u(8, 42)
    .ue(0) // seq_parameter_set_id
    .ue(0) // log2_max_frame_num_minus4
    .ue(2) // pic_order_cnt_type: output order is decoding order
    .ue(1) // max_num_ref_frames
    .u(1, 0) // gaps_in_frame_num_value_allowed_flag
    .ue(columns - 1)
    .ue(rows - 1)
    .u(1, 1) // frame_mbs_only_flag
    .u(1, 1) // direct_8x8_inference_flag
    .u(1, 0) // frame_cropping_flag
    // Usability information, for its last part only: no picture is ever held back
    // for reordering. Without it a decoder keeps as many pictures as the level
    // allows before it shows the first one.
    .u(1, 1) // vui_parameters_present_flag
    .u(1, 0) // aspect_ratio_info_present_flag
    .u(1, 0) // overscan_info_present_flag
    .u(1, 0) // video_signal_type_present_flag
    .u(1, 0) // chroma_loc_info_present_flag
    .u(1, 0) // timing_info_present_flag
    .u(1, 0) // nal_hrd_parameters_present_flag
    .u(1, 0) // vcl_hrd_parameters_present_flag
    .u(1, 0) // pic_struct_present_flag
    .u(1, 1) // bitstream_restriction_flag
    .u(1, 1) // motion_vectors_over_pic_boundaries_flag
    .ue(0) // max_bytes_per_pic_denom
    .ue(0) // max_bits_per_mb_denom
    .ue(16) // log2_max_mv_length_horizontal
    .ue(16) // log2_max_mv_length_vertical
    .ue(0) // max_num_reorder_frames
    .ue(1) // max_dec_frame_buffering
    .trailing();
  const pps = new Bits()
    .ue(0) // pic_parameter_set_id
    .ue(0) // seq_parameter_set_id
    .u(1, 0) // entropy_coding_mode_flag: CAVLC
    .u(1, 0) // bottom_field_pic_order_in_frame_present_flag
    .ue(0) // num_slice_groups_minus1
    .ue(0) // num_ref_idx_l0_default_active_minus1
    .ue(0) // num_ref_idx_l1_default_active_minus1
    .u(1, 0) // weighted_pred_flag
    .u(2, 0) // weighted_bipred_idc
    .se(0) // pic_init_qp_minus26
    .se(0) // pic_init_qs_minus26
    .se(0) // chroma_qp_index_offset
    .u(1, 1) // deblocking_filter_control_present_flag
    .u(1, 0) // constrained_intra_pred_flag
    .u(1, 0) // redundant_pic_cnt_present_flag
    .trailing();
  let frameNumber = 0,
    keys = 0;
  return {
    width,
    height,
    config: Buffer.concat([nal(0x67, sps.bytes), nal(0x68, pps.bytes)]),
    key(shades = [128]) {
      frameNumber = 0;
      const slice = new Bits()
        .ue(0) // first_mb_in_slice
        .ue(7) // slice_type: I, for every slice of the picture
        .ue(0) // pic_parameter_set_id
        .u(4, 0) // frame_num
        .ue(keys++ % 16) // idr_pic_id
        .u(1, 0) // no_output_of_prior_pics_flag
        .u(1, 0) // long_term_reference_flag
        .se(0) // slice_qp_delta
        .ue(1); // disable_deblocking_filter_idc: off
      const grey = Buffer.alloc(128, 128);
      for (let row = 0; row < rows; row++) {
        const shade = shades[Math.floor((row * shades.length) / rows)];
        const luma = Buffer.alloc(256, shade);
        for (let column = 0; column < columns; column++)
          // mb_type I_PCM, zeros to the next byte, then the samples themselves.
          slice.ue(25).align().raw(luma).raw(grey);
      }
      return nal(0x65, slice.trailing().bytes);
    },
    delta() {
      frameNumber = (frameNumber + 1) % 16;
      return nal(
        0x41,
        new Bits()
          .ue(0) // first_mb_in_slice
          .ue(5) // slice_type: P
          .ue(0) // pic_parameter_set_id
          .u(4, frameNumber)
          .u(1, 0) // num_ref_idx_active_override_flag
          .u(1, 0) // ref_pic_list_modification_flag_l0
          .u(1, 0) // adaptive_ref_pic_marking_mode_flag
          .se(0) // slice_qp_delta
          .ue(1) // disable_deblocking_filter_idc
          .ue(columns * rows) // mb_skip_run: every macroblock
          .trailing().bytes,
      );
    },
  };
}
