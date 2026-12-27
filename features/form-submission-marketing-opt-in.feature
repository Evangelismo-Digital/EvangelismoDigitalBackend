Feature: Marketing e-mail opt-in on the evangelism form
  As a visitor of ApologetIA
  I want to choose, explicitly, whether I receive marketing e-mails
  So that I am only subscribed when I ticked the box, and the form works either way

  Scenario: An explicit opt-in is accepted and handed to the marketing queue after the response
    Given the API is running
    When the client submits the form with marketingOptIn true
    Then the response status is 201
    And the response body has the same shape as a form without the opt-in
    And the consent is handed to the marketing queue

  Scenario: A malformed opt-in never fails the form and is passed on untouched for the server to reject
    Given the API is running
    When the client submits the form with marketingOptIn "true"
    Then the response status is 201
    And the use case received marketingOptIn "true" as a string
    And nothing is handed to the marketing queue

  Scenario: A returning visitor who opts in gets the usual conflict, and their opt-in is delivered
    Given the API is running
    And the visitor already sent the form once
    When the client submits the form with marketingOptIn true
    Then the response status is 409
    And the response body is the usual conflict
    And the consent is handed to the marketing queue

  Scenario: The response does not wait for a stalled marketing hand-off
    Given the API is running
    And the marketing queue never answers
    When the client submits the form with marketingOptIn true
    Then the response status is 201

  Scenario: The form's own e-mails are not queued when they are muted
    Given the API is running
    And the form e-mails are muted
    When the client submits the form without an opt-in
    Then the response status is 201
    And no form e-mail is queued
