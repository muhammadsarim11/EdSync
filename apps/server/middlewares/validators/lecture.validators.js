import { body, param } from 'express-validator';

export const moduleIdParamValidator = [
  param('moduleId').isMongoId().withMessage('A valid moduleId is required.')
];

export const lectureIdParamValidator = [
  param('id').isMongoId().withMessage('A valid lecture id is required.')
];

// Links are shown to students as clickable links / embedded players, so only
// full http(s) URLs are accepted - no javascript:, data: or scheme-less values.
// An empty string is allowed and clears the link.
const optionalUrl = (field) =>
  body(field)
    .optional({ checkFalsy: true })
    .trim()
    .isURL({ protocols: ['http', 'https'], require_protocol: true })
    .withMessage(`${field} must be a full link starting with http:// or https://.`);

export const createLectureValidator = [
  ...moduleIdParamValidator,
  body('title').trim().notEmpty().withMessage('title is required.'),
  body('orderIndex').isInt({ min: 0 }).withMessage('orderIndex must be a non-negative integer.'),
  body('type').isIn(['Live', 'Recorded']).withMessage('type must be Live or Recorded.'),
  optionalUrl('videoUrl'),
  optionalUrl('resourceUrl'),
  body('durationInMinutes')
    .optional()
    .isInt({ min: 0 })
    .withMessage('durationInMinutes must be a non-negative integer.')
];

export const updateLectureValidator = [
  ...lectureIdParamValidator,
  body('title').optional().trim().notEmpty().withMessage('title cannot be empty.'),
  body('orderIndex').optional().isInt({ min: 0 }).withMessage('orderIndex must be a non-negative integer.'),
  body('type').optional().isIn(['Live', 'Recorded']).withMessage('type must be Live or Recorded.'),
  optionalUrl('videoUrl'),
  optionalUrl('resourceUrl'),
  body('durationInMinutes')
    .optional()
    .isInt({ min: 0 })
    .withMessage('durationInMinutes must be a non-negative integer.')
];
