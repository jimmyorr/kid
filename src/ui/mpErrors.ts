// Localized text for multiplayer errors.

import { t } from '../i18n';

/**
 * Server and client multiplayer errors arrive as English sentences: show the localized version of known ones, and a
 * generic localized message (with the original text for bug reports) otherwise.
 */
export function localizeMpError(message: string): string {
  const trimmed = message.trim();
  const known = MP_ERRORS[trimmed];
  if (known) return known();
  const status = /^Server returned (\d+)$/.exec(trimmed);
  if (status) return t('The multiplayer server returned an error ({status}).', { status: status[1] });
  const unknownMap = /^Unknown map:\s*(.+)$/.exec(trimmed);
  if (unknownMap) return t('Unknown map: {map}', { map: unknownMap[1] });
  return trimmed ? `${t('Something went wrong.')} (${trimmed})` : t('Something went wrong.');
}

const MP_ERRORS: Record<string, () => string> = {
  'No multiplayer server URL configured.': () => t('Multiplayer server is unavailable.'),
  'Offline — local and bot games still work.': () => t('Offline — local and bot games still work.'),
  'Could not reach multiplayer server.': () => t('Could not reach multiplayer server.'),
  'Invalid room code.': () => t('Enter a valid room code.'),
  'Room not found.': () => t('Room not found.'),
  'Connection timed out.': () => t('Connection timed out.'),
  'Invalid JSON message.': () => t('Invalid message.'),
  'Invalid message.': () => t('Invalid message.'),
  'Server error.': () => t('Server error.'),
  'Could not allocate room code.': () => t('Could not allocate room code.'),
  'Invalid request body.': () => t('Invalid request body.'),
  'Invalid seats.': () => t('Invalid seats.'),
  'Games require 2 or 3 players.': () => t('Games require 2 or 3 players.'),
  'Invalid bot level.': () => t('Invalid bot level.'),
  'Seat 1 must remain human (host).': () => t('Seat 1 must remain human (host).'),
  'Not seated.': () => t('Not seated.'),
  'Cannot leave a seat once the game has started.': () => t('Cannot leave a seat once the game has started.'),
  'The host cannot vacate seat 1.': () => t('The host cannot vacate seat 1.'),
  'Cannot rename after the game starts.': () => t('Cannot rename after the game starts.'),
  'Only the host can change room settings.': () => t('Only the host can change room settings.'),
  'Cannot change settings after the game starts.': () => t('Cannot change settings after the game starts.'),
  'Only the host can start the game.': () => t('Only the host can start the game.'),
  'Game has already started.': () => t('Game has already started.'),
  'Waiting for all human seats to be filled.': () => t('Waiting for all human seats to be filled.'),
  'Only seated players can start a rematch.': () => t('Only seated players can start a rematch.'),
  'Game is not finished yet.': () => t('Game is not finished yet.'),
  'Game has not started yet.': () => t('Game has not started yet.'),
  'Invalid game state.': () => t('Invalid game state.'),
  'Game is already over.': () => t('Game is already over.'),
  'Not your turn.': () => t('Not your turn.'),
  'Illegal move.': () => t('Illegal move.'),
};
