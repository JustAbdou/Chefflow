const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

const OPENING_TASKS = [
  'Check fridge and freezer temperatures',
  'Check probe thermometer is clean and working',
  'Check handwash basin has soap and paper towels',
  'Check food is in date and stored correctly',
  'Check deliveries and overnight storage',
  'Switch on equipment and confirm it is working',
];

const CLOSING_TASKS = [
  'Store open food safely and label it',
  'Clean and sanitise food preparation surfaces',
  'Clean equipment used during service',
  'Dispose of waste and clean bins',
  'Check fridge and freezer temperatures',
  'Secure the premises',
];

const CLEANING_TASKS = [
  {taskName: 'Clean food preparation surfaces', frequency: 'daily', daysOfWeek: DAYS_OF_WEEK},
  {taskName: 'Clean sinks and handwash basins', frequency: 'daily', daysOfWeek: DAYS_OF_WEEK},
  {taskName: 'Sweep and mop kitchen floors', frequency: 'daily', daysOfWeek: DAYS_OF_WEEK},
  {taskName: 'Clean fridge and freezer handles and doors', frequency: 'weekly', daysOfWeek: []},
  {taskName: 'Clean extractor filters', frequency: 'weekly', daysOfWeek: []},
  {taskName: 'Deep clean ovens and cooking equipment', frequency: 'monthly', daysOfWeek: []},
  {taskName: 'Clean behind and underneath equipment', frequency: 'monthly', daysOfWeek: []},
];

module.exports = {
  DAYS_OF_WEEK,
  OPENING_TASKS,
  CLOSING_TASKS,
  CLEANING_TASKS,
};
