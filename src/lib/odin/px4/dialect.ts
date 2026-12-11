/**
 * Bounded MAVLink 2 common-dialect constants.
 * CRC extras are the values in mavlink/c_library_v2 `MAVLINK_MESSAGE_CRCS`
 * for the dialect PX4 v1.18.0 speaks. See `px4/px4.lock.json`.
 * The PX4 tree itself is not vendored.
 */

export const MSG = {
  HEARTBEAT: 0,
  SET_MODE: 11,
  LOCAL_POSITION_NED: 32,
  GLOBAL_POSITION_INT: 33,
  COMMAND_LONG: 76,
  COMMAND_ACK: 77,
  SET_POSITION_TARGET_LOCAL_NED: 84,
} as const;

/** msgid → CRC_EXTRA. Only messages this backend encodes or checks. */
export const CRC_EXTRA: Record<number, number> = {
  [MSG.HEARTBEAT]: 50,
  [MSG.SET_MODE]: 89,
  [MSG.LOCAL_POSITION_NED]: 185,
  [MSG.GLOBAL_POSITION_INT]: 104,
  [MSG.COMMAND_LONG]: 152,
  [MSG.COMMAND_ACK]: 143,
  [MSG.SET_POSITION_TARGET_LOCAL_NED]: 143,
};

export const CMD = {
  NAV_RETURN_TO_LAUNCH: 20,
  COMPONENT_ARM_DISARM: 400,
} as const;

/**
 * Closed set. Flight termination, servo, relay, and actuator commands are
 * rejected by the encoder even if a caller asks for them.
 */
export const ALLOWED_COMMANDS = new Set<number>([
  CMD.NAV_RETURN_TO_LAUNCH,
  CMD.COMPONENT_ARM_DISARM,
]);

export const PX4_OFFBOARD_MODE = 6 << 16;
export const MAV_MODE_FLAG_CUSTOM_MODE_ENABLED = 1;
export const MAV_MODE_FLAG_SAFETY_ARMED = 128;

/** Ground-station identity on the wire. Not a vehicle. */
export const ODIN_SYSID = 255;
export const ODIN_COMPID = 190;
export const AUTOPILOT_COMPID = 1;
export const MAV_FRAME_LOCAL_NED = 1;

/** Ignore velocity, acceleration, yaw, and yaw rate. Position only. */
export const POSITION_TYPEMASK = 3576;
